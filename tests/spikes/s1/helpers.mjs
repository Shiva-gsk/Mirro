import { Server } from "@hocuspocus/server";
import { HocuspocusProvider } from "@hocuspocus/provider";
import WebSocket from "ws";
import * as Y from "yjs";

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

export function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function createVarUintReader(bytes) {
  let pos = 0;
  function readVarUint() {
    let num = 0;
    let mult = 1;
    let byte;
    do {
      if (pos >= bytes.length) {
        throw new Error("Truncated varuint in Hocuspocus message");
      }
      byte = bytes[pos++];
      num += (byte & 0x7f) * mult;
      mult *= 128;
    } while (byte & 0x80);
    return num;
  }
  return {
    readVarUint,
    readBytes(length) {
      if (pos + length > bytes.length) {
        throw new Error("Truncated payload in Hocuspocus message");
      }
      const slice = bytes.slice(pos, pos + length);
      pos += length;
      return slice;
    },
  };
}

export function extractSyncPayload(raw) {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const reader = createVarUintReader(bytes);
  const nameLength = reader.readVarUint();
  reader.readBytes(nameLength);
  const type = reader.readVarUint();
  if (type !== MessageType.Sync) {
    throw new Error(`Not a sync message: type ${type}`);
  }
  reader.readVarUint();
  const payloadLength = reader.readVarUint();
  return reader.readBytes(payloadLength);
}

/**
 * Decodes the unencrypted header of a Hocuspocus wire message:
 * document routing key, message type, and for Sync messages the y-protocols sync type.
 */
export function parseWireMessage(raw) {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const reader = createVarUintReader(bytes);
  const nameLength = reader.readVarUint();
  const documentName = new TextDecoder().decode(reader.readBytes(nameLength));
  const type = reader.readVarUint();
  const syncType = type === MessageType.Sync ? reader.readVarUint() : null;
  return { documentName, type, syncType, byteLength: bytes.length };
}

export async function startHocuspocus(config = {}) {
  const server = new Server({
    port: 0,
    address: "127.0.0.1",
    quiet: true,
    debounce: 0,
    maxDebounce: 0,
    ...config,
  });
  await server.listen();
  const port = server.address.port;
  return {
    server,
    port,
    url: `ws://127.0.0.1:${port}`,
  };
}

export function createClient(url, { name, token, document = new Y.Doc(), WebSocketPolyfill = WebSocket, ...config } = {}) {
  const events = {
    synced: 0,
    stateless: [],
    outgoing: [],
    closes: [],
    disconnects: [],
    statuses: [],
    authenticationFailed: [],
  };

  const provider = new HocuspocusProvider({
    url,
    name,
    token,
    document,
    WebSocketPolyfill,
    delay: 10_000,
    ...config,
    onSynced: () => {
      events.synced += 1;
    },
    onStateless: ({ payload }) => {
      events.stateless.push(payload);
    },
    onOutgoingMessage: ({ message }) => {
      events.outgoing.push(message);
    },
    onClose: ({ event }) => {
      events.closes.push({ code: event?.code, reason: event?.reason });
    },
    onDisconnect: ({ event }) => {
      events.disconnects.push({ code: event?.code, reason: event?.reason });
    },
    onStatus: ({ status }) => {
      events.statuses.push(status);
    },
    onAuthenticationFailed: ({ reason }) => {
      events.authenticationFailed.push(reason);
    },
  });

  return { provider, document, events };
}

export async function waitFor(predicate, { timeout = 4000, interval = 10, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    let result;
    try {
      result = await predicate();
    } catch {
      result = false;
    }
    if (result) {
      return result;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out after ${timeout} ms waiting for ${label}`);
}

export function destroyClient(client) {
  try {
    client.provider.destroy();
  } catch {
    // Provider may already be torn down after a server close.
  }
}
