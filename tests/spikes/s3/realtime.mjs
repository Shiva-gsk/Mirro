import { Server } from "@hocuspocus/server";
import { HocuspocusProvider } from "@hocuspocus/provider";
import WebSocket from "ws";
import * as Y from "yjs";

export function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function startHocuspocus(config = {}) {
  const server = new Server({
    port: 0,
    address: "127.0.0.1",
    quiet: true,
    debounce: 0,
    maxDebounce: 0,
    onAuthenticate({ connectionConfig }) {
      connectionConfig.readOnly = false;
      return { role: "editor" };
    },
    ...config,
  });
  await server.listen();
  return {
    server,
    port: server.address.port,
    url: `ws://127.0.0.1:${server.address.port}`,
  };
}

export function createClient(url, { name, token, document = new Y.Doc(), ...config } = {}) {
  const events = { synced: 0 };
  const provider = new HocuspocusProvider({
    url,
    name,
    token,
    document,
    WebSocketPolyfill: WebSocket,
    delay: 10_000,
    ...config,
    onSynced: () => {
      events.synced += 1;
    },
  });
  return { provider, document, events };
}

export function destroyClient(client) {
  try {
    client.provider.destroy();
  } catch {
    // Provider may already be torn down.
  }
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

export function directTransactor(server, name, context) {
  return async (fn) => {
    const direct = await server.hocuspocus.openDirectConnection(name, context);
    try {
      let result;
      await direct.transact((doc) => {
        result = fn(doc);
      });
      return result;
    } finally {
      await direct.disconnect();
    }
  };
}
