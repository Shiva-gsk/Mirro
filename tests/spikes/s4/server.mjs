import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Server } from "@hocuspocus/server";
import * as Y from "yjs";
import { BoardPersistQueue } from "../s1/persist-queue.mjs";

export const MessageType = {
  Sync: 0,
  Awareness: 1,
  Auth: 2,
  QueryAwareness: 3,
  SyncReply: 4,
  Stateless: 5,
  BroadcastStateless: 6,
  Close: 7,
  SyncStatus: 8,
  Ping: 9,
  Pong: 10,
};

export const SyncType = {
  Step1: 0,
  Step2: 1,
  Update: 2,
};

function createVarUintReader(bytes) {
  let pos = 0;
  return {
    readVarUint() {
      let num = 0;
      let mult = 1;
      let byte;
      do {
        if (pos >= bytes.length) {
          throw new Error("Truncated varuint");
        }
        byte = bytes[pos++];
        num += (byte & 0x7f) * mult;
        mult *= 128;
      } while (byte & 0x80);
      return num;
    },
    readBytes(length) {
      if (pos + length > bytes.length) {
        throw new Error("Truncated payload");
      }
      const slice = bytes.slice(pos, pos + length);
      pos += length;
      return slice;
    },
  };
}

export function parseWireMessage(raw) {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const reader = createVarUintReader(bytes);
  const nameLength = reader.readVarUint();
  const documentName = new TextDecoder().decode(reader.readBytes(nameLength));
  const type = reader.readVarUint();
  const syncType = type === MessageType.Sync ? reader.readVarUint() : null;
  return { documentName, type, syncType, byteLength: bytes.length };
}

function isCountedSyncMessage(header) {
  return (
    header.type === MessageType.Sync &&
    (header.syncType === SyncType.Step2 || header.syncType === SyncType.Update)
  );
}

export function hashToken(token) {
  return createHash("sha256").update(token).digest();
}

function updateIdOf(update) {
  return createHash("sha256").update(update).digest("hex");
}

export function canWriteRole(role) {
  return role === "owner" || role === "editor";
}

export function boardIdFromDocumentName(documentName) {
  if (!documentName.startsWith("board:")) {
    throw new Error(`Unsupported document name: ${documentName}`);
  }
  return documentName.slice("board:".length);
}

function toPlain(value) {
  if (value instanceof Y.Map) {
    const output = {};
    for (const key of [...value.keys()].sort()) {
      output[key] = toPlain(value.get(key));
    }
    return output;
  }
  if (value instanceof Y.Array) {
    return value.toArray().map(toPlain);
  }
  return value;
}

export function readDocState(doc) {
  if (!doc) return null;
  const objects = doc.getMap("objects");
  const output = {};
  for (const id of [...objects.keys()].sort()) {
    output[id] = toPlain(objects.get(id));
  }
  return { objects: output };
}

export async function readPersistedState(pool, boardId) {
  const result = await pool.query(
    "SELECT payload FROM board_updates WHERE board_id = $1 ORDER BY sequence ASC",
    [boardId],
  );
  const doc = new Y.Doc();
  for (const row of result.rows) {
    Y.applyUpdate(doc, new Uint8Array(row.payload));
  }
  return readDocState(doc);
}

export async function seedAccess(pool, { boardId = randomUUID() } = {}) {
  const workspaceId = randomUUID();
  const ownerId = randomUUID();
  const editorId = randomUUID();
  const peerId = randomUUID();
  const viewerId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query(
      `INSERT INTO users (id, display_name)
       VALUES ($1, 'Board Owner'), ($2, 'Offline Editor'), ($3, 'Online Peer'), ($4, 'Read Only')`,
      [ownerId, editorId, peerId, viewerId],
    );
    await client.query(
      "INSERT INTO workspaces (id, name, created_by) VALUES ($1, 'Offline Workspace', $2)",
      [workspaceId, ownerId],
    );
    await client.query(
      "INSERT INTO boards (id, workspace_id, name, created_by) VALUES ($1, $2, 'Offline Board', $3)",
      [boardId, workspaceId, ownerId],
    );
    await client.query(
      `INSERT INTO board_members (board_id, user_id, role, added_by)
       VALUES ($1, $2, 'owner', $2), ($1, $3, 'editor', $2), ($1, $4, 'editor', $2), ($1, $5, 'viewer', $2)`,
      [boardId, ownerId, editorId, peerId, viewerId],
    );

    const editorToken = randomBytes(24).toString("hex");
    const peerToken = randomBytes(24).toString("hex");
    const viewerToken = randomBytes(24).toString("hex");
    for (const [userId, token] of [
      [editorId, editorToken],
      [peerId, peerToken],
      [viewerId, viewerToken],
    ]) {
      await client.query(
        `INSERT INTO auth_tokens (user_id, token_hash, kind, expires_at)
         VALUES ($1, $2, 'session', now() + interval '1 hour')`,
        [userId, hashToken(token)],
      );
    }

    return {
      boardId,
      workspaceId,
      documentName: `board:${boardId}`,
      owner: { userId: ownerId },
      editor: { userId: editorId, token: editorToken },
      peer: { userId: peerId, token: peerToken },
      viewer: { userId: viewerId, token: viewerToken },
    };
  } finally {
    client.release();
  }
}

export async function setBoardRole(pool, boardId, userId, role) {
  const result = await pool.query(
    "UPDATE board_members SET role = $3 WHERE board_id = $1 AND user_id = $2 RETURNING role",
    [boardId, userId, role],
  );
  if (result.rowCount !== 1) {
    throw new Error(`Board member not found: ${boardId}/${userId}`);
  }
  return result.rows[0].role;
}

export async function startRealtime(pool, config = {}) {
  const stats = {
    authenticated: [],
    readOnlyDrops: [],
    accepted: [],
    acks: [],
    changes: [],
  };
  const queues = new Map();
  const acceptedCounts = new WeakMap();
  let ackHeld = false;
  let releaseAckGate = null;
  let ackGate = Promise.resolve();

  function queueFor(documentName) {
    const boardId = boardIdFromDocumentName(documentName);
    let queue = queues.get(boardId);
    if (!queue) {
      queue = new BoardPersistQueue({ pool, boardId, maxBatchSize: 100 });
      queues.set(boardId, queue);
    }
    return queue;
  }

  const server = new Server({
    port: 0,
    address: "127.0.0.1",
    quiet: true,
    debounce: 0,
    maxDebounce: 0,
    async onLoadDocument({ document, documentName }) {
      const boardId = boardIdFromDocumentName(documentName);
      const result = await pool.query(
        "SELECT payload FROM board_updates WHERE board_id = $1 ORDER BY sequence ASC",
        [boardId],
      );
      for (const row of result.rows) {
        Y.applyUpdate(document, new Uint8Array(row.payload));
      }
      return document;
    },
    async onAuthenticate({ token, documentName, connectionConfig, socketId }) {
      const boardId = boardIdFromDocumentName(documentName);
      const tokenResult = await pool.query(
        `SELECT user_id, board_id, (expires_at > now()) AS active, (revoked_at IS NULL) AS not_revoked
         FROM auth_tokens WHERE token_hash = $1`,
        [hashToken(token ?? "")],
      );
      const tokenRow = tokenResult.rows[0];
      if (!tokenRow || !tokenRow.active || !tokenRow.not_revoked) {
        throw new Error("unauthorized");
      }
      if (tokenRow.board_id && tokenRow.board_id !== boardId) {
        throw new Error("forbidden");
      }
      const roleResult = await pool.query(
        "SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2",
        [boardId, tokenRow.user_id],
      );
      const role = roleResult.rows[0]?.role;
      if (!role) {
        throw new Error("forbidden");
      }
      const readOnly = !canWriteRole(role);
      connectionConfig.readOnly = readOnly;
      const context = {
        userId: tokenRow.user_id,
        role,
        boardId,
        documentName,
      };
      stats.authenticated.push({
        userId: tokenRow.user_id,
        role,
        readOnly,
        documentName,
        socketId,
      });
      return context;
    },
    beforeHandleMessage({ update, connection, documentName }) {
      let header;
      try {
        header = parseWireMessage(update);
      } catch {
        return;
      }
      if (!isCountedSyncMessage(header)) return;
      if (connection.readOnly) {
        stats.readOnlyDrops.push({
          documentName,
          userId: connection.context?.userId ?? null,
          role: connection.context?.role ?? null,
          syncType: header.syncType,
          byteLength: header.byteLength,
        });
        return;
      }
      const n = (acceptedCounts.get(connection) ?? 0) + 1;
      acceptedCounts.set(connection, n);
      stats.accepted.push({
        documentName,
        userId: connection.context?.userId ?? null,
        syncType: header.syncType,
        n,
      });
    },
    async afterHandleMessage({ update, connection, documentName }) {
      if (connection.readOnly) return;
      let header;
      try {
        header = parseWireMessage(update);
      } catch {
        return;
      }
      if (!isCountedSyncMessage(header)) return;
      const n = acceptedCounts.get(connection) ?? 0;
      if (n === 0) return;
      if (ackHeld) await ackGate;
      await queueFor(documentName).flush();
      try {
        connection.sendStateless(JSON.stringify({ type: "saved", n }));
        stats.acks.push({
          documentName,
          userId: connection.context?.userId ?? null,
          n,
        });
      } catch {
        // Connection closed while the batch was committing.
      }
    },
    onChange({ update, documentName, connection }) {
      const bytes = new Uint8Array(update);
      const entry = {
        documentName,
        updateId: updateIdOf(bytes),
        origin: connection ? "user" : "eval",
        actorId: connection?.context?.userId ?? null,
      };
      stats.changes.push(entry);
      queueFor(documentName).enqueue({
        updateId: entry.updateId,
        payload: bytes,
        origin: entry.origin,
        actorId: entry.actorId,
      });
    },
    ...config,
  });
  await server.listen();
  const port = server.address.port;
  return {
    server,
    port,
    url: `ws://127.0.0.1:${port}`,
    stats,
    holdAcks() {
      if (ackHeld) return;
      ackHeld = true;
      ackGate = new Promise((resolve) => {
        releaseAckGate = () => {
          ackHeld = false;
          releaseAckGate = null;
          resolve();
        };
      });
    },
    releaseAcks() {
      if (releaseAckGate) releaseAckGate();
    },
    async flush() {
      for (const queue of queues.values()) {
        await queue.flush();
      }
    },
    async destroy() {
      releaseAckGate?.();
      await server.destroy();
    },
  };
}

export async function seedServerDocument(realtime, documentName, mutate) {
  const direct = await realtime.server.hocuspocus.openDirectConnection(documentName, {
    kind: "seed",
  });
  try {
    let result;
    await direct.transact((doc) => {
      result = mutate(doc);
    });
    return result;
  } finally {
    await direct.disconnect();
  }
}

export function getServerDocument(realtime, documentName) {
  return realtime.server.hocuspocus.documents.get(documentName);
}
