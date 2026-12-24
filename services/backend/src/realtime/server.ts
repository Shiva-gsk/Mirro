import { createHash } from "node:crypto";
import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import {
  Hocuspocus,
  type Connection,
  type DirectConnection,
} from "@hocuspocus/server";
import type { Pool } from "pg";
import type WebSocket from "ws";
import { WebSocketServer } from "ws";
import * as Y from "yjs";
import type { BackendConfig } from "../config.js";
import { extractSyncPayload, parseEnvelope, SyncType } from "./envelope.js";
import { loadBoardDocument } from "./loader.js";
import { BoardPersistQueue, type CommitResult } from "./persist-queue.js";

export interface RealtimeContext {
  kind: "connection";
  boardId: string;
  userId: string;
  role: "owner" | "editor" | "commenter" | "viewer";
  actorId: string;
}

export interface CreateRealtimeOptions {
  pool: Pool;
  config: BackendConfig;
}

export interface RealtimeServer {
  attach(httpServer: HttpServer): void;
  destroy(): Promise<void>;
  flush(): Promise<void>;
  stats(): { documents: number; connections: number; queues: number };
  getLiveDocument(boardId: string): Y.Doc | undefined;
  openDirectConnection(
    boardId: string,
    context: RealtimeContext,
  ): Promise<DirectConnection>;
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

export function createRealtime(options: CreateRealtimeOptions): RealtimeServer {
  const { pool, config } = options;
  const queues = new Map<string, BoardPersistQueue>();
  const acceptedCounts = new WeakMap<Connection<RealtimeContext>, number>();
  const pendingAcks = new Map<
    string,
    Array<{ connection: Connection<RealtimeContext>; sequence: number }>
  >();
  const allowedOrigins = new Set(config.allowedOrigins);
  let attachedServer: HttpServer | undefined;
  let destroyed = false;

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
      connectionConfig.readOnly = isRealtimeRoleReadOnly(context.role);
      return context;
    },
    onLoadDocument: async ({ document, documentName }) => {
      const boardId = boardIdFromDocumentName(documentName);
      if (!boardId) {
        throw new Error("unknown board");
      }
      const loaded = await loadBoardDocument(pool, boardId);
      Y.applyUpdate(document, Y.encodeStateAsUpdate(loaded));
      return document;
    },
    beforeHandleMessage: async ({ connection, update, documentName }) => {
      if (connection.readOnly) {
        return;
      }
      const boardId = boardIdFromDocumentName(documentName);
      if (!boardId) {
        rejectConnection(connection, 4400, "rejected:unknown-board");
      }

      let envelope;
      try {
        envelope = parseEnvelope(update);
      } catch {
        rejectConnection(connection, 4400, "rejected:malformed-envelope");
      }
      if (envelope.messageType === 5) {
        rejectConnection(connection, 4400, "rejected:client-stateless");
      }
      if (envelope.messageType === 0) {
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
          rejectConnection(connection, 4400, "rejected:malformed-envelope");
        }
        if (payload.byteLength > config.yjsUpdateLimitBytes) {
          rejectConnection(connection, 4400, "rejected:update-too-large");
        }
      }
    },
    onChange: async ({ documentName, update, connection, transactionOrigin }) => {
      if (
        typeof transactionOrigin === "object" &&
        transactionOrigin !== null &&
        "source" in transactionOrigin &&
        transactionOrigin.source !== "connection"
      ) {
        return;
      }
      const boardId = boardIdFromDocumentName(documentName);
      if (!boardId) {
        return;
      }
      const updateId = createHash("sha256").update(update).digest("hex");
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
      if (connection) {
        const next = (acceptedCounts.get(connection) ?? 0) + 1;
        acceptedCounts.set(connection, next);
        pendingAcks.set(updateId, [
          ...(pendingAcks.get(updateId) ?? []),
          { connection, sequence: next },
        ]);
      }
      queue.enqueue({
        updateId,
        payload: update,
        origin: "user",
        ...(connection ? { actorId: connection.context.actorId } : {}),
      });
    },
  });

  function sendCommittedAcks(result: CommitResult): void {
    for (const committed of result.committed) {
      const waiters = pendingAcks.get(committed.updateId);
      if (!waiters) {
        continue;
      }
      for (const waiter of waiters) {
        waiter.connection.sendStateless(
          JSON.stringify({ type: "saved", n: waiter.sequence }),
        );
      }
      pendingAcks.delete(committed.updateId);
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
      hocuspocus.handleConnection(webSocket as unknown as WebSocket, request as unknown as Request);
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
  };
}
