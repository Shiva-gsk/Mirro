import assert from "node:assert/strict";
import test from "node:test";
import WebSocket from "ws";
import * as Y from "yjs";
import {
  MessageType,
  SyncType,
  createClient,
  destroyClient,
  extractSyncPayload,
  parseWireMessage,
  sleep,
  startHocuspocus,
  waitFor,
} from "./helpers.mjs";

async function shutdown(server, clients) {
  for (const client of clients) {
    destroyClient(client);
  }
  await server.destroy();
}

test("(a) read-only connections have sync step2 and update writes dropped before apply", async () => {
  const before = [];
  const changes = [];
  const { server, url } = await startHocuspocus({
    onAuthenticate({ token, connectionConfig }) {
      const isWriter = token.startsWith("editor");
      connectionConfig.readOnly = !isWriter;
      return { role: token };
    },
    beforeHandleMessage({ update, connection }) {
      before.push({
        role: connection.context?.role,
        readOnly: connection.readOnly,
        header: parseWireMessage(update),
      });
    },
    onChange({ update, transactionOrigin, connection }) {
      changes.push({
        update: new Uint8Array(update),
        source: transactionOrigin?.source,
        socketId: connection?.socketId ?? null,
      });
    },
  });
  const clients = [];
  try {
    const editor = createClient(url, { name: "board-a", token: "editor" });
    clients.push(editor);
    await waitFor(() => editor.events.synced > 0, { label: "editor synced" });

    editor.document.getMap("objects").set("baseline-object", new Y.Map());
    const serverDoc = () => server.hocuspocus.documents.get("board-a");
    await waitFor(() => serverDoc()?.getMap("objects").has("baseline-object"), {
      label: "baseline on server",
    });
    await waitFor(() => changes.length >= 1, { label: "baseline change hook" });
    const changesBeforeViewer = changes.length;

    const viewerDoc = new Y.Doc();
    viewerDoc.getMap("objects").set("offline-from-viewer", new Y.Map());
    const viewer = createClient(url, {
      name: "board-a",
      token: "viewer",
      document: viewerDoc,
    });
    clients.push(viewer);

    await waitFor(
      () =>
        before.some(
          (entry) =>
            entry.role === "viewer" &&
            entry.header.type === MessageType.Sync &&
            entry.header.syncType === SyncType.Step2,
        ),
      { label: "viewer sync step2 reaching hook" },
    );

    viewer.document.getMap("objects").set("live-from-viewer", new Y.Map());
    await waitFor(
      () =>
        before.some(
          (entry) =>
            entry.role === "viewer" &&
            entry.header.type === MessageType.Sync &&
            entry.header.syncType === SyncType.Update,
        ),
      { label: "viewer update reaching hook" },
    );
    await sleep(100);

    const serverObjects = serverDoc().getMap("objects");
    assert.equal(serverObjects.has("offline-from-viewer"), false);
    assert.equal(serverObjects.has("live-from-viewer"), false);
    assert.equal(editor.document.getMap("objects").has("offline-from-viewer"), false);
    assert.equal(editor.document.getMap("objects").has("live-from-viewer"), false);

    const viewerMessages = before.filter((entry) => entry.role === "viewer");
    assert.ok(viewerMessages.length >= 2);
    assert.ok(viewerMessages.every((entry) => entry.readOnly === true));
    assert.ok(
      viewerMessages.some(
        (entry) => entry.header.type === MessageType.Sync && entry.header.syncType === SyncType.Step2,
      ),
    );
    assert.ok(
      viewerMessages.some(
        (entry) => entry.header.type === MessageType.Sync && entry.header.syncType === SyncType.Update,
      ),
    );
    assert.equal(changes.length, changesBeforeViewer);

    editor.document.getMap("objects").set("editor-live", new Y.Map());
    await waitFor(() => serverDoc().getMap("objects").has("editor-live"), {
      label: "editor update applied",
    });
    await waitFor(() => viewer.document.getMap("objects").has("editor-live"), {
      label: "viewer receives editor update",
    });
    assert.equal(viewer.document.getMap("objects").has("offline-from-viewer"), true);
  } finally {
    await shutdown(server, clients);
  }
});

test("(b) onChange exposes applied update bytes and origin; raw hook bytes are the envelope", async () => {
  const before = [];
  const changes = [];
  const { server, url } = await startHocuspocus({
    onAuthenticate({ connectionConfig }) {
      connectionConfig.readOnly = false;
      return { role: "editor" };
    },
    beforeHandleMessage({ update, connection }) {
      before.push({
        raw: new Uint8Array(update),
        header: parseWireMessage(update),
        socketId: connection.socketId,
      });
    },
    onChange({ update, transactionOrigin, connection }) {
      changes.push({
        update: new Uint8Array(update),
        source: transactionOrigin?.source,
        connectionSource: transactionOrigin?.connection ? "connection" : null,
        socketId: connection?.socketId ?? null,
      });
    },
  });
  const clients = [];
  try {
    const editor = createClient(url, { name: "board-b", token: "editor" });
    clients.push(editor);
    await waitFor(() => editor.events.synced > 0, { label: "editor synced" });
    await sleep(50);
    before.length = 0;
    changes.length = 0;

    editor.document.transact(() => {
      const objects = editor.document.getMap("objects");
      const object = new Y.Map();
      objects.set("object-from-client", object);
      object.set("text", "hello");
    });

    await waitFor(() => changes.length === 1, { label: "single applied update" });
    const updateMessage = before.find(
      (entry) =>
        entry.header.type === MessageType.Sync && entry.header.syncType === SyncType.Update,
    );
    assert.ok(updateMessage, "expected a sync update envelope in beforeHandleMessage");
    assert.equal(updateMessage.header.documentName, "board-b");

    const extracted = extractSyncPayload(updateMessage.raw);
    const change = changes[0];
    assert.deepEqual(Buffer.from(extracted), Buffer.from(change.update));
    assert.ok(updateMessage.raw.length > change.update.length);
    assert.equal(change.source, "connection");
    assert.equal(change.connectionSource, "connection");
    assert.equal(change.socketId, updateMessage.socketId);

    const replay = new Y.Doc();
    Y.applyUpdate(replay, change.update);
    const replayedObject = replay.getMap("objects").get("object-from-client");
    assert.ok(replayedObject instanceof Y.Map);
    assert.equal(replayedObject.get("text"), "hello");

    const changesBeforeAwareness = changes.length;
    editor.provider.awareness.setLocalStateField("cursor", { x: 1, y: 2 });
    await waitFor(
      () => before.some((entry) => entry.header.type === MessageType.Awareness),
      { label: "awareness message reaching hook" },
    );
    await sleep(100);
    assert.equal(changes.length, changesBeforeAwareness);
  } finally {
    await shutdown(server, clients);
  }
});

test("(c) server direct transaction broadcasts to connected clients", async () => {
  const changes = [];
  const { server, url } = await startHocuspocus({
    onAuthenticate({ connectionConfig }) {
      connectionConfig.readOnly = false;
      return { role: "editor" };
    },
    onChange({ update, transactionOrigin, connection }) {
      changes.push({
        update: new Uint8Array(update),
        source: transactionOrigin?.source,
        context: transactionOrigin?.context,
        socketId: connection?.socketId ?? null,
      });
    },
  });
  const clients = [];
  let direct;
  try {
    const editor = createClient(url, { name: "board-c", token: "editor" });
    clients.push(editor);
    await waitFor(() => editor.events.synced > 0, { label: "editor synced" });

    direct = await server.hocuspocus.openDirectConnection("board-c", {
      kind: "gateway-probe",
    });
    await direct.transact((document) => {
      const objects = document.getMap("objects");
      const object = new Y.Map();
      objects.set("gateway-object", object);
      object.set("x", 10);
    });

    await waitFor(
      () =>
        changes.some(
          (change) =>
            change.source === "local" && change.context?.kind === "gateway-probe",
        ),
      { label: "local origin change" },
    );
    const localChange = changes.find((change) => change.source === "local");
    assert.equal(localChange.socketId, null);

    await waitFor(() => editor.document.getMap("objects").has("gateway-object"), {
      label: "client received direct transaction",
    });
    assert.equal(editor.document.getMap("objects").get("gateway-object").get("x"), 10);
    const serverDoc = server.hocuspocus.documents.get("board-c");
    assert.equal(serverDoc.getMap("objects").get("gateway-object").get("x"), 10);
  } finally {
    if (direct) {
      await direct.disconnect();
    }
    await shutdown(server, clients);
  }
});

test("(d) stock throw blocks before apply, clears queued updates, and only sends a protocol close", async () => {
  const originalError = console.error;
  console.error = () => {};
  let releaseGate;
  const gate = new Promise((resolve) => {
    releaseGate = resolve;
  });
  let gateReached = false;
  const before = [];
  const changes = [];
  const sockets = [];

  const { server, url } = await startHocuspocus({
    onAuthenticate({ token, connectionConfig }) {
      connectionConfig.readOnly = false;
      return { role: token };
    },
    async beforeHandleMessage({ update, connection }) {
      const header = parseWireMessage(update);
      before.push({ role: connection.context?.role, header });
      if (
        connection.context?.role === "editor-target" &&
        header.type === MessageType.Sync &&
        header.syncType === SyncType.Update &&
        !gateReached
      ) {
        gateReached = true;
        await gate;
        const error = new Error("rejected:test");
        error.code = 4400;
        error.reason = "rejected:test";
        throw error;
      }
    },
    onChange({ update, transactionOrigin, connection }) {
      changes.push({
        update: new Uint8Array(update),
        source: transactionOrigin?.source,
        socketId: connection?.socketId ?? null,
      });
    },
  });
  const clients = [];
  try {
    const peer = createClient(url, { name: "board-d", token: "editor-peer" });
    clients.push(peer);
    await waitFor(() => peer.events.synced > 0, { label: "peer synced" });

    class TrackingWebSocket extends WebSocket {
      constructor(...args) {
        super(...args);
        sockets.push(this);
      }
    }
    const target = createClient(url, {
      name: "board-d",
      token: "editor-target",
      WebSocketPolyfill: TrackingWebSocket,
    });
    clients.push(target);
    await waitFor(() => target.events.synced > 0, { label: "target synced" });
    assert.equal(sockets.length, 1);
    const targetSocket = sockets[0];
    assert.equal(server.hocuspocus.getConnectionsCount(), 2);

    const objects = target.document.getMap("objects");
    objects.set("first-object", new Y.Map());
    await waitFor(() => gateReached, { label: "gate reached" });

    objects.set("second-object", new Y.Map());
    await waitFor(
      () =>
        server
          .hocuspocus
          .documents.get("board-d")
          ?.getConnections()
          .some((connection) => connection.messageQueue?.length >= 1),
      { label: "second update queued behind first" },
    );
    releaseGate();

    await waitFor(() => target.events.closes.length > 0, { label: "target provider close" });
    await waitFor(() => server.hocuspocus.getConnectionsCount() === 1, {
      label: "target removed from server document",
    });
    await sleep(100);

    const serverDoc = server.hocuspocus.documents.get("board-d");
    for (const id of ["first-object", "second-object"]) {
      assert.equal(serverDoc?.getMap("objects").has(id), false);
      assert.equal(peer.document.getMap("objects").has(id), false);
    }
    assert.equal(changes.length, 0);
    assert.equal(
      before.filter(
        (entry) =>
          entry.role === "editor-target" &&
          entry.header.type === MessageType.Sync &&
          entry.header.syncType === SyncType.Update,
      ).length,
      1,
    );

    assert.ok(target.events.closes.length >= 1);
    assert.deepEqual(target.events.closes[0], { code: 1000, reason: "rejected:test" });
    assert.equal(targetSocket.readyState, WebSocket.OPEN);
  } finally {
    releaseGate();
    await shutdown(server, clients);
    console.error = originalError;
  }
});

test("(d) explicit websocket close with our code before throwing delivers code 4400", async () => {
  const originalError = console.error;
  console.error = () => {};
  let rejected = false;
  const changes = [];
  const rawCloses = [];
  const sockets = [];

  const { server, url } = await startHocuspocus({
    onAuthenticate({ token, connectionConfig }) {
      connectionConfig.readOnly = false;
      return { role: token };
    },
    beforeHandleMessage({ update, connection }) {
      const header = parseWireMessage(update);
      if (
        !rejected &&
        header.type === MessageType.Sync &&
        header.syncType === SyncType.Update
      ) {
        rejected = true;
        connection.webSocket.close(4400, "rejected:test");
        const error = new Error("rejected:test");
        error.code = 4400;
        error.reason = "rejected:test";
        throw error;
      }
    },
    onChange({ update, transactionOrigin, connection }) {
      changes.push({
        update: new Uint8Array(update),
        source: transactionOrigin?.source,
        socketId: connection?.socketId ?? null,
      });
    },
  });
  const clients = [];
  try {
    class TrackingWebSocket extends WebSocket {
      constructor(...args) {
        super(...args);
        sockets.push(this);
        this.addEventListener("close", (event) => {
          rawCloses.push({ code: event.code, reason: event.reason });
        });
      }
    }
    const target = createClient(url, {
      name: "board-d-explicit",
      token: "editor",
      WebSocketPolyfill: TrackingWebSocket,
    });
    clients.push(target);
    assert.equal(sockets.length, 1);
    const targetSocket = sockets[0];
    await waitFor(() => target.events.synced > 0, { label: "target synced" });

    target.document.getMap("objects").set("blocked-object", new Y.Map());
    await waitFor(() => rawCloses.length > 0, { label: "raw websocket close" });
    await waitFor(() => target.events.closes.length > 0, { label: "provider close" });
    await waitFor(() => server.hocuspocus.getConnectionsCount() === 0, {
      label: "server connection removed",
    });
    await waitFor(() => targetSocket.readyState === WebSocket.CLOSED, {
      label: "raw socket closed",
    });

    assert.deepEqual(rawCloses, [{ code: 4400, reason: "rejected:test" }]);
    assert.ok(target.events.closes.length >= 1);
    assert.ok(
      target.events.closes.every(
        (event) => event.code === 4400 && event.reason === "rejected:test",
      ),
    );
    assert.equal(target.events.closes.some((event) => event.code === 1000), false);
    assert.ok(target.events.disconnects.length >= 1);
    assert.ok(
      target.events.disconnects.every(
        (event) => event.code === 4400 && event.reason === "rejected:test",
      ),
    );

    const serverDoc = server.hocuspocus.documents.get("board-d-explicit");
    assert.equal(serverDoc?.getMap("objects").has("blocked-object") ?? false, false);
    assert.equal(changes.length, 0);
  } finally {
    await shutdown(server, clients);
    console.error = originalError;
  }
});

test("(d2) provider counts update messages via outgoingMessage and sync step2 via wire wrapper", async () => {
  const { server, url } = await startHocuspocus({
    onAuthenticate({ connectionConfig }) {
      connectionConfig.readOnly = false;
      return { role: "editor" };
    },
  });
  const clients = [];
  try {
    const sent = [];
    class CountingWebSocket extends WebSocket {
      send(data, ...rest) {
        sent.push(parseWireMessage(data));
        return super.send(data, ...rest);
      }
    }
    const document = new Y.Doc();
    document.getMap("objects").set("offline-object", new Y.Map());
    const client = createClient(url, {
      name: "board-d2",
      token: "editor",
      document,
      WebSocketPolyfill: CountingWebSocket,
    });
    clients.push(client);
    await waitFor(() => client.events.synced > 0, { label: "client synced" });

    const countSent = (syncType) =>
      sent.filter(
        (message) => message.type === MessageType.Sync && message.syncType === syncType,
      ).length;
    assert.ok(countSent(SyncType.Step1) >= 1);
    assert.ok(countSent(SyncType.Step2) >= 1);
    assert.equal(countSent(SyncType.Update), 0);

    const step2Outgoing = client.events.outgoing.find(
      (message) => message.constructor?.name === "OutgoingMessage",
    );
    assert.ok(step2Outgoing, "sync step2 reply is sent as generic OutgoingMessage");
    assert.equal(step2Outgoing.type, undefined);
    assert.equal(step2Outgoing.description, undefined);
    assert.equal(step2Outgoing.toUint8Array().length, 0);

    sent.length = 0;
    client.events.outgoing.length = 0;
    document.getMap("objects").set("live-object", new Y.Map());
    await waitFor(() => countSent(SyncType.Update) === 1, { label: "live update counted" });
    const updateOutgoing = client.events.outgoing.find(
      (message) => message.description === "A document update",
    );
    assert.ok(updateOutgoing, "expected UpdateMessage in outgoingMessage event");
    const parsedOutgoing = parseWireMessage(updateOutgoing.toUint8Array());
    assert.equal(parsedOutgoing.type, MessageType.Sync);
    assert.equal(parsedOutgoing.syncType, SyncType.Update);

    sent.length = 0;
    client.events.outgoing.length = 0;
    document.transact(() => {
      document.getMap("objects").set("second-object", new Y.Map());
    });
    document.transact(() => {
      document.getMap("objects").set("third-object", new Y.Map());
    });
    await waitFor(() => countSent(SyncType.Update) === 2, {
      label: "two transactions counted",
    });
    assert.equal(
      client.events.outgoing.filter((message) => message.description === "A document update")
        .length,
      2,
    );
  } finally {
    await shutdown(server, clients);
  }
});

test("(e) server stateless saved ack reaches only the targeted connection", async () => {
  const { server, url } = await startHocuspocus({
    onAuthenticate({ token, connectionConfig }) {
      connectionConfig.readOnly = false;
      return { role: token };
    },
  });
  const clients = [];
  try {
    const editor = createClient(url, { name: "board-e", token: "editor" });
    const peer = createClient(url, { name: "board-e", token: "editor-peer" });
    clients.push(editor, peer);
    await waitFor(
      () => editor.events.synced > 0 && peer.events.synced > 0,
      { label: "both clients synced" },
    );

    const serverDoc = server.hocuspocus.documents.get("board-e");
    const editorConnection = [...serverDoc.getConnections()].find(
      (connection) => connection.context?.role === "editor",
    );
    const ack = JSON.stringify({ type: "saved", n: 3 });
    editorConnection.sendStateless(ack);
    await waitFor(() => editor.events.stateless.length === 1, {
      label: "editor receives saved ack",
    });
    await sleep(50);
    assert.equal(editor.events.stateless[0], ack);
    assert.equal(peer.events.stateless.length, 0);

    const broadcast = JSON.stringify({ type: "saved", n: 4 });
    serverDoc.broadcastStateless(broadcast);
    await waitFor(
      () => editor.events.stateless.length === 2 && peer.events.stateless.length === 1,
      { label: "broadcast stateless reaches all" },
    );
    assert.equal(editor.events.stateless[1], broadcast);
    assert.equal(peer.events.stateless[0], broadcast);
  } finally {
    await shutdown(server, clients);
  }
});
