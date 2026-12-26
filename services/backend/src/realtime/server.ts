import { createHash } from "node:crypto";
import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import {
  Hocuspocus,
  type Connection,
  type DirectConnection,
} from "@hocuspocus/server";
import type { Pool } from "pg";
import { WebSocketServer, type RawData } from "ws";
import * as Y from "yjs";
import type { BackendConfig } from "../config.js";
import { compactBoard } from "./compaction.js";
import { extractSyncPayload, MessageType, parseEnvelope, SyncType } from "./envelope.js";
import { loadBoardDocument } from "./loader.js";
import { BoardPersistQueue, type CommitResult } from "./persist-queue.js";
import {
  rebuildShadowDoc,
  repairDocument,
  validateUpdateOnShadow,
  validateUpdateStage1,
} from "./validation.js";

export interface RealtimeContext {
  kind: "connection" | "gateway";
  boardId: string;
  userId: string;
  role: "owner" | "editor" | "commenter" | "viewer";
  actorId: string;
  skipPersist?: boolean;
}

export interface CreateRealtimeOptions {
  pool: Pool;
  config: BackendConfig;
}

export interface RealtimeServer {
  attach(httpServer: HttpServer): void;
  destroy(): Promise<void>;
  flush(): Promise<void>;
  stats(): {
    documents: number;
    connections: number;
    queues: number;
    rejectedCount: number;
    repairedCount: number;
  };
  getLiveDocument(boardId: string): Y.Doc | undefined;
  openDirectConnection(
    boardId: string,
    context: RealtimeContext,
  ): Promise<DirectConnection>;
  closeUserConnections(boardId: string, userId: string, code?: number, reason?: string): void;
  getPersistQueue(boardId: string): BoardPersistQueue;
}

function boardIdFromDocumentName(documentName: string): string | undefined {
  if (!documentName.startsWith("board:")) {
    return undefined;
  }
  const boardId = documentName.slice("board:".length);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(boardId)
    ? boardId
    : undefined;
}

function hashToken(token: string): Buffer {
  return Buffer.from(createHash("sha256").update(token).digest());
}

function rawDataToUint8Array(data: RawData): Uint8Array {
  if (Array.isArray(data)) {
    return new Uint8Array(Buffer.concat(data));
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

export function isRealtimeRoleReadOnly(
  role: "owner" | "editor" | "commenter" | "viewer",
): boolean {
  return role === "commenter" || role === "viewer";
}

export async function resolveRealtimeContext(
  pool: Pool,
  boardId: string,
  token: string,
): Promise<RealtimeContext | undefined> {
  const tokenHash = hashToken(token);
  const result = await pool.query(
    `SELECT at.user_id, bm.role
     FROM auth_tokens at
     LEFT JOIN board_members bm
       ON bm.user_id = at.user_id AND bm.board_id = $1
     WHERE at.token_hash = $2
       AND at.expires_at > now()
       AND at.revoked_at IS NULL
       AND (
         (at.kind = 'eval' AND at.board_id = $1)
         OR (at.kind = 'session')
       )`,
    [boardId, tokenHash],
  );
  if (result.rowCount !== 1) {
    return undefined;
  }
  const row = result.rows[0] as {
    user_id: string;
    role: "owner" | "editor" | "commenter" | "viewer" | null;
  };
  if (!row.role) {
    return undefined;
  }
  return {
    kind: "connection",
    boardId,
    userId: row.user_id,
    role: row.role,
    actorId: row.user_id,
  };
}

function rejectConnection(connection: Connection<RealtimeContext>, code: 4400 | 4409, reason: string): never {
  connection.webSocket.close(code, reason);
  const error = new Error(reason) as Error & { code: number; reason: string };
  error.code = code;
  error.reason = reason;
  throw error;
}

const ALLOWED_MESSAGE_TYPES = new Set<number>([
  MessageType.Sync,
  MessageType.Awareness,
  MessageType.Auth,
  MessageType.QueryAwareness,
  MessageType.Close,
]);

export function createRealtime(options: CreateRealtimeOptions): RealtimeServer {
  const { pool, config } = options;
  const queues = new Map<string, BoardPersistQueue>();
  const shadows = new Map<string, Y.Doc>();
  const updatesSinceCompact = new Map<string, number>();
  const compactingBoards = new Set<string>();
  const acceptedCounts = new WeakMap<Connection<RealtimeContext>, number>();
  const pendingAcceptedSequences = new WeakMap<Connection<RealtimeContext>, number>();
  const completedSequences = new WeakMap<Connection<RealtimeContext>, Set<number>>();
  const acknowledgedSequences = new WeakMap<Connection<RealtimeContext>, number>();
  const pendingAcks = new Map<
    string,
    Array<{ connection: Connection<RealtimeContext>; sequence: number }>
  >();
  const activeConnections = new Map<string, Connection<RealtimeContext>>();
  const rejectionStrikes = new Map<string, number[]>();
  const allowedOrigins = new Set(config.allowedOrigins);
  let attachedServer: HttpServer | undefined;
  let destroyed = false;
  let rejectedCount = 0;
  let repairedCount = 0;

  function getOrCreateQueue(boardId: string): BoardPersistQueue {
    let queue = queues.get(boardId);
    if (!queue) {
      queue = new BoardPersistQueue({
        pool,
        boardId,
        maxBatchSize: 50,
        onCommitted(result) {
          sendCommittedAcks(result);
        },
      });
      queues.set(boardId, queue);
    }
    return queue;
  }

  function recordRejection(userId: string): void {
    rejectedCount += 1;
    const now = Date.now();
    const recent = (rejectionStrikes.get(userId) ?? []).filter((ts) => now - ts < 60_000);
    recent.push(now);
    rejectionStrikes.set(userId, recent);
  }

  function isUserBlocked(userId: string): boolean {
    const now = Date.now();
    const recent = (rejectionStrikes.get(userId) ?? []).filter((ts) => now - ts < 60_000);
    rejectionStrikes.set(userId, recent);
    return recent.length >= 3;
  }

  function markSequenceComplete(
    connection: Connection<RealtimeContext>,
    sequence: number,
  ): void {
    let completed = completedSequences.get(connection);
    if (!completed) {
      completed = new Set<number>();
      completedSequences.set(connection, completed);
    }
    completed.add(sequence);

    const previous = acknowledgedSequences.get(connection) ?? 0;
    let acknowledged = previous;
    while (completed.has(acknowledged + 1)) {
      completed.delete(acknowledged + 1);
      acknowledged += 1;
    }
    if (acknowledged > previous) {
      acknowledgedSequences.set(connection, acknowledged);
      connection.sendStateless(JSON.stringify({ type: "saved", n: acknowledged }));
    }
  }

  const hocuspocus = new Hocuspocus<RealtimeContext>({
    name: "mirro",
    timeout: 30_000,
    debounce: 2_000,
    unloadImmediately: true,
    onAuthenticate: async ({ token, documentName, connectionConfig }) => {
      const boardId = boardIdFromDocumentName(documentName);
      if (!boardId) {
        throw new Error("unauthorized");
      }
      const context = await resolveRealtimeContext(pool, boardId, token);
      if (!context) {
        throw new Error("unauthorized");
      }
      if (isUserBlocked(context.userId)) {
        throw new Error("temporarily blocked");
      }
      connectionConfig.readOnly = isRealtimeRoleReadOnly(context.role);
      return context;
    },
    connected: async ({ connection }) => {
      activeConnections.set(connection.socketId, connection);
    },
    onDisconnect: async ({ socketId }) => {
      activeConnections.delete(socketId);
    },
    onLoadDocument: async ({ document, documentName }) => {
      const boardId = boardIdFromDocumentName(documentName);
      if (!boardId) {
        throw new Error("unknown board");
      }
      const loaded = await loadBoardDocument(pool, boardId);
      const state = Y.encodeStateAsUpdate(loaded);
      if (state.byteLength > 0) {
        Y.applyUpdate(document, state);
      }
      shadows.set(boardId, rebuildShadowDoc(document));
      return document;
    },
    afterUnloadDocument: async ({ documentName }) => {
      const boardId = boardIdFromDocumentName(documentName);
      if (boardId) {
        shadows.delete(boardId);
      }
    },
    beforeHandleMessage: async ({ connection, update, documentName, document }) => {
      const boardId = boardIdFromDocumentName(documentName);
      if (!boardId) {
        rejectConnection(connection, 4400, "rejected:unknown-board");
      }

      let envelope;
      try {
        envelope = parseEnvelope(update);
      } catch {
        recordRejection(connection.context.userId);
        rejectConnection(connection, 4400, "rejected:malformed-envelope");
      }

      if (!ALLOWED_MESSAGE_TYPES.has(envelope.messageType)) {
        recordRejection(connection.context.userId);
        rejectConnection(connection, 4400, "rejected:disallowed-message-type");
      }

      if (connection.readOnly) {
        return;
      }

      if (envelope.messageType === MessageType.Sync) {
        if (
          envelope.syncType !== SyncType.Step2 &&
          envelope.syncType !== SyncType.Update
        ) {
          return;
        }
        let payload: Uint8Array;
        try {
          payload = extractSyncPayload(update);
        } catch {
          recordRejection(connection.context.userId);
          rejectConnection(connection, 4400, "rejected:malformed-envelope");
        }

        const isSyncStep2 = envelope.syncType === SyncType.Step2;
        const stage1 = validateUpdateStage1(payload, isSyncStep2, {
          yjsUpdateLimitBytes: config.yjsUpdateLimitBytes,
          yjsSyncStep2LimitBytes: config.yjsSyncStep2LimitBytes,
        });
        if (!stage1.ok) {
          recordRejection(connection.context.userId);
          rejectConnection(connection, stage1.code, stage1.reason);
        }

        const shadow = shadows.get(boardId) ?? rebuildShadowDoc(document);
        shadows.set(boardId, shadow);
        const stage2 = validateUpdateOnShadow(shadow, document, payload);
        if (!stage2.ok) {
          shadows.set(boardId, rebuildShadowDoc(document));
          if (stage2.code === 4400) {
            recordRejection(connection.context.userId);
          }
          rejectConnection(connection, stage2.code, stage2.reason);
        }

        const next = (acceptedCounts.get(connection) ?? 0) + 1;
        acceptedCounts.set(connection, next);
        pendingAcceptedSequences.set(connection, next);
      }
    },
    afterHandleMessage: async ({ connection }) => {
      const pending = pendingAcceptedSequences.get(connection);
      if (pending === undefined) {
        return;
      }
      pendingAcceptedSequences.delete(connection);
      markSequenceComplete(connection, pending);
    },
    onChange: async ({ document, documentName, update, connection, transactionOrigin }) => {
      const boardId = boardIdFromDocumentName(documentName);
      if (!boardId) {
        return;
      }

      const originObj =
        typeof transactionOrigin === "object" && transactionOrigin !== null
          ? (transactionOrigin as { source?: string; context?: RealtimeContext })
          : undefined;

      if (originObj?.source === "local") {
        const shadow = shadows.get(boardId);
        if (shadow) {
          Y.applyUpdate(shadow, update);
        }
        if (originObj.context?.skipPersist) {
          return;
        }
      }

      if (originObj?.source && originObj.source !== "connection" && originObj.source !== "local") {
        return;
      }

      const queue = getOrCreateQueue(boardId);
      const updateId = createHash("sha256").update(update).digest("hex");

      if (connection) {
        let sequence = pendingAcceptedSequences.get(connection);
        if (sequence === undefined) {
          sequence = (acceptedCounts.get(connection) ?? 0) + 1;
          acceptedCounts.set(connection, sequence);
        } else {
          pendingAcceptedSequences.delete(connection);
        }
        pendingAcks.set(updateId, [
          ...(pendingAcks.get(updateId) ?? []),
          { connection, sequence },
        ]);
      }

      queue.enqueue({
        updateId,
        payload: update,
        origin: originObj?.context?.kind === "gateway" ? "eval" : "user",
        ...(connection
          ? { actorId: connection.context.actorId }
          : originObj?.context?.actorId
            ? { actorId: originObj.context.actorId }
            : {}),
      });

      const nextCount = (updatesSinceCompact.get(boardId) ?? 0) + 1;
      if (nextCount >= config.compactEveryUpdates && !compactingBoards.has(boardId)) {
        updatesSinceCompact.set(boardId, 0);
        compactingBoards.add(boardId);
        void compactBoard(pool, boardId, config)
          .catch(() => undefined)
          .finally(() => {
            compactingBoards.delete(boardId);
          });
      } else {
        updatesSinceCompact.set(boardId, nextCount);
      }

      if (originObj?.source === "connection") {
        const repaired = repairDocument(document, config.maxObjectsPerBoard);
        if (repaired.update && repaired.repairs.length > 0) {
          repairedCount += repaired.repairs.length;
          const repairUpdateId = createHash("sha256").update(repaired.update).digest("hex");
          queue.enqueue({
            updateId: repairUpdateId,
            payload: repaired.update,
            origin: "repair",
          });
        }
      }
    },
  });

  function sendCommittedAcks(result: CommitResult): void {
    const durableUpdateIds = new Set<string>();
    for (const committed of result.committed) {
      durableUpdateIds.add(committed.updateId);
    }
    for (const duplicate of result.duplicates) {
      durableUpdateIds.add(duplicate);
    }
    for (const updateId of durableUpdateIds) {
      const waiters = pendingAcks.get(updateId);
      if (!waiters) {
        continue;
      }
      for (const waiter of waiters) {
        markSequenceComplete(waiter.connection, waiter.sequence);
      }
      pendingAcks.delete(updateId);
    }
  }

  const websocketServer = new WebSocketServer({ noServer: true });

  function handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const origin = request.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      socket.destroy();
      return;
    }
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== "/realtime") {
      socket.destroy();
      return;
    }
    websocketServer.handleUpgrade(request, socket, head, (webSocket) => {
      const clientConnection = hocuspocus.handleConnection(
        webSocket as unknown as Parameters<typeof hocuspocus.handleConnection>[0],
        request as unknown as Request,
      );
      webSocket.on("message", (data: RawData) => {
        clientConnection.handleMessage(rawDataToUint8Array(data));
      });
      webSocket.on("close", (code: number, reason: Buffer) => {
        clientConnection.handleClose({ code, reason: reason.toString() });
      });
      webSocket.on("pong", () => {
        clientConnection.touch();
      });
      websocketServer.emit("connection", webSocket, request);
    });
  }

  return {
    attach(httpServer: HttpServer) {
      if (attachedServer) {
        throw new Error("Realtime server is already attached");
      }
      attachedServer = httpServer;
      httpServer.on("upgrade", handleUpgrade);
    },
    async destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      if (attachedServer) {
        attachedServer.off("upgrade", handleUpgrade);
      }
      await hocuspocus.destroy();
      await new Promise<void>((resolve) => websocketServer.close(() => resolve()));
    },
    async flush() {
      await Promise.all(Array.from(queues.values(), (queue) => queue.flush()));
    },
    stats() {
      return {
        documents: hocuspocus.getDocumentsCount(),
        connections: hocuspocus.getConnectionsCount(),
        queues: queues.size,
        rejectedCount,
        repairedCount,
      };
    },
    getLiveDocument(boardId: string) {
      return hocuspocus.documents.get(`board:${boardId}`);
    },
    async openDirectConnection(boardId: string, context: RealtimeContext) {
      if (!boardIdFromDocumentName(`board:${boardId}`)) {
        throw new Error("unknown board");
      }
      return hocuspocus.openDirectConnection(`board:${boardId}`, context);
    },
    closeUserConnections(boardId: string, userId: string, code = 4001, reason = "role-changed") {
      for (const conn of activeConnections.values()) {
        if (conn.context.boardId === boardId && conn.context.userId === userId) {
          conn.webSocket.close(code, reason);
        }
      }
    },
    getPersistQueue(boardId: string) {
      return getOrCreateQueue(boardId);
    },
  };
}
