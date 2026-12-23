import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";

const params = new URLSearchParams(location.search);
const wsUrl = params.get("ws");
const boardId = params.get("board");
const token = params.get("token");
const initialRole = params.get("role") ?? "editor";

if (!wsUrl || !boardId || !token) {
  throw new Error("Missing ws, board or token query parameter");
}

const documentName = `board:${boardId}`;
const boardDbName = `mirro-board:${boardId}`;
const journalDbName = `mirro-journal:${boardId}`;
const recoveryDbName = `mirro-recovery:${boardId}`;
const demotedStorageKey = `mirro-demoted:${boardId}`;

const MessageType = { Sync: 0, Stateless: 5 };
const SyncType = { Step2: 1, Update: 2 };
const textDecoder = new TextDecoder();

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function openDatabase(name, storeName, keyPath) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(storeName)) {
        database.createObjectStore(storeName, keyPath ? { keyPath } : undefined);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error(`Failed to open ${name}`));
  });
}

function openBoardDatabase(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("updates")) {
        database.createObjectStore("updates", { autoIncrement: true });
      }
      if (!database.objectStoreNames.contains("custom")) {
        database.createObjectStore("custom");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error(`Failed to open ${name}`));
  });
}

async function idbGetAll(database, storeName) {
  const store = database.transaction(storeName, "readonly").objectStore(storeName);
  return requestResult(store.getAll());
}

async function idbGet(database, storeName, key) {
  const store = database.transaction(storeName, "readonly").objectStore(storeName);
  return requestResult(store.get(key));
}

async function idbPut(database, storeName, value) {
  const transaction = database.transaction(storeName, "readwrite");
  transaction.objectStore(storeName).put(value);
  await transactionDone(transaction);
}

async function idbAdd(database, storeName, value) {
  const transaction = database.transaction(storeName, "readwrite");
  transaction.objectStore(storeName).add(value);
  await transactionDone(transaction);
}

function deleteIndexedDb(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error(`Failed to delete ${name}`));
    request.onblocked = () => reject(new Error(`Deleting ${name} was blocked`));
  });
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

function readObjectFromDoc(targetDoc, objectId) {
  const value = targetDoc.getMap("objects").get(objectId);
  return value === undefined ? null : toPlain(value);
}

function readDocObjects(targetDoc) {
  const objects = targetDoc.getMap("objects");
  const output = {};
  for (const objectId of [...objects.keys()].sort()) {
    output[objectId] = toPlain(objects.get(objectId));
  }
  return output;
}

function readVarUint(bytes, state) {
  let value = 0;
  let multiplier = 1;
  for (;;) {
    if (state.offset >= bytes.length) return null;
    const byte = bytes[state.offset];
    state.offset += 1;
    value += (byte & 0x7f) * multiplier;
    multiplier *= 128;
    if ((byte & 0x80) === 0) return value;
  }
}

function parseOutgoingHeader(data) {
  let bytes;
  if (data instanceof Uint8Array) bytes = data;
  else if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
  else return null;
  const state = { offset: 0 };
  const nameLength = readVarUint(bytes, state);
  if (nameLength === null || state.offset + nameLength > bytes.length) return null;
  state.offset += nameLength;
  const type = readVarUint(bytes, state);
  if (type === null) return null;
  const syncType = type === MessageType.Sync ? readVarUint(bytes, state) : null;
  return { type, syncType };
}

function isCountedSyncHeader(header) {
  return (
    header !== null &&
    header.type === MessageType.Sync &&
    (header.syncType === SyncType.Step2 || header.syncType === SyncType.Update)
  );
}

function readVarString(bytes, state) {
  const length = readVarUint(bytes, state);
  if (length === null || state.offset + length > bytes.length) return null;
  const value = textDecoder.decode(bytes.subarray(state.offset, state.offset + length));
  state.offset += length;
  return value;
}

function parseIncomingStatelessPayload(data, expectedDocumentName) {
  let bytes;
  if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
  else if (data instanceof Uint8Array) bytes = data;
  else return null;
  const state = { offset: 0 };
  const incomingDocumentName = readVarString(bytes, state);
  if (incomingDocumentName !== expectedDocumentName) return null;
  const type = readVarUint(bytes, state);
  if (type !== MessageType.Stateless) return null;
  return readVarString(bytes, state);
}

let doc = null;
let persistence = null;
let session = null;
let activeSocket = null;
let journalDb = null;
let journalEntries = [];
let revision = 0;
let browserOffline = !navigator.onLine;
let wantConnected = false;
let resetting = false;
let resetCount = 0;
let demoted = sessionStorage.getItem(demotedStorageKey) === "1";
let banner = null;
let recovery = null;
let recoveryError = null;
let failNextRecoveryWrite = false;
let lastStatus = null;
let statusHistory = [];

function createSession() {
  return {
    wsStatus: "disconnected",
    connected: false,
    authenticated: false,
    scope: null,
    synced: false,
    sentN: 0,
    ackedN: 0,
    revisionAtLastSend: 0,
    duplicateNext: false,
    demotionHandling: false,
    provider: null,
    websocket: null,
  };
}

class CountingWebSocket extends WebSocket {
  constructor(url) {
    super(url);
    this.binaryType = "arraybuffer";
    if (activeSocket) activeSocket.isActiveSocket = false;
    this.isActiveSocket = true;
    // Both sides count per connection and reset on reconnect (ADR-0001 §5).
    // The new connection's Sync Step2 must carry offline edits and be acked
    // before the journal clears.
    if (session) {
      session.sentN = 0;
      session.ackedN = 0;
      session.revisionAtLastSend = 0;
    }
    // The polyfill tracks the one live socket instance for send/ack accounting.
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    activeSocket = this;
    this.addEventListener("message", (event) => {
      if (!this.isActiveSocket) return;
      const payload = parseIncomingStatelessPayload(event.data, documentName);
      if (payload !== null) handleStateless(payload, this);
    });
  }

  send(data) {
    const current = session;
    if (this.isActiveSocket && current && activeSocket === this) {
      const header = parseOutgoingHeader(data);
      if (isCountedSyncHeader(header)) {
        const duplicate = header.syncType === SyncType.Update && current.duplicateNext;
        if (duplicate) current.duplicateNext = false;
        const frames = duplicate ? 2 : 1;
        current.sentN += frames;
        current.revisionAtLastSend = revision;
        refreshStatus();
        if (duplicate) {
          super.send(data);
          super.send(data);
          return;
        }
      }
    }
    super.send(data);
  }
}

function computeStatus() {
  if (
    !navigator.onLine ||
    browserOffline ||
    !session ||
    !session.connected ||
    session.wsStatus !== "connected"
  ) {
    return "Offline";
  }
  if (!session.synced) return "Saving";
  if (session.scope === "readonly") return "Saved";
  if (session.ackedN < session.sentN) return "Saving";
  if (session.provider && session.provider.unsyncedChanges > 0) return "Saving";
  if (revision !== session.revisionAtLastSend) return "Saving";
  return "Saved";
}

function refreshStatus() {
  const status = computeStatus();
  if (status !== lastStatus) {
    lastStatus = status;
    statusHistory.push(status);
    const statusElement = document.getElementById("save-status");
    if (statusElement) statusElement.textContent = status;
  }
  const roleElement = document.getElementById("role");
  if (roleElement) {
    roleElement.textContent = session?.scope ?? initialRole;
  }
  return status;
}

function scheduleRefresh() {
  queueMicrotask(() => refreshStatus());
}

function stopSession(current) {
  try {
    current.provider?.destroy();
  } catch {
    // Provider may already be destroyed.
  }
  try {
    current.websocket?.destroy();
  } catch {
    // WebSocket provider may already be destroyed.
  }
}

function renderBanner() {
  const bannerElement = document.getElementById("banner");
  const textElement = document.getElementById("banner-text");
  const countElement = document.getElementById("banner-count");
  if (!bannerElement || !textElement || !countElement) return;
  if (banner?.visible) {
    bannerElement.hidden = false;
    textElement.textContent = `Access changed to read-only. ${banner.unsavedCount} unsaved change(s) were not saved.`;
    countElement.textContent = String(banner.unsavedCount);
  } else {
    bannerElement.hidden = true;
    textElement.textContent = "";
    countElement.textContent = "";
  }
}

function assertCanWrite() {
  if (resetting || demoted || initialRole === "viewer" || session?.scope === "readonly") {
    throw new Error("read-only");
  }
}

async function appendJournal(entry) {
  if (!journalDb) throw new Error("Journal database is not open");
  await idbAdd(journalDb, "entries", entry);
  journalEntries.push(entry);
}

async function clearJournalUpTo(maxRevision) {
  const removable = journalEntries.filter((entry) => entry.revision <= maxRevision);
  if (removable.length === 0) return;
  if (journalDb) {
    const transaction = journalDb.transaction("entries", "readwrite");
    const store = transaction.objectStore("entries");
    for (const entry of removable) store.delete(entry.revision);
    await transactionDone(transaction);
  }
  journalEntries = journalEntries.filter((entry) => entry.revision > maxRevision);
}

async function readJournal() {
  if (!journalDb) return [];
  const entries = await idbGetAll(journalDb, "entries");
  entries.sort((a, b) => a.revision - b.revision);
  return entries;
}

async function writeRecovery(record) {
  const database = await openDatabase(recoveryDbName, "recovery", "id");
  try {
    await idbPut(database, "recovery", record);
  } finally {
    database.close();
  }
}

async function readRecoveryRecord() {
  const database = await openDatabase(recoveryDbName, "recovery", "id");
  try {
    return (await idbGet(database, "recovery", "latest")) ?? null;
  } finally {
    database.close();
  }
}

function handleStateless(payload, socket) {
  const current = session;
  if (!current || socket !== activeSocket) return;
  let message;
  try {
    message = JSON.parse(payload);
  } catch {
    return;
  }
  if (message?.type !== "saved" || typeof message.n !== "number") return;
  current.ackedN = Math.max(current.ackedN, message.n);
  if (current.ackedN >= current.sentN) {
    void clearJournalUpTo(current.revisionAtLastSend);
  }
  refreshStatus();
}

function handleAuthenticated(current, scope) {
  if (current !== session) return;
  current.authenticated = true;
  current.scope = scope;
  if (initialRole === "editor" && scope === "readonly" && !demoted && !resetting) {
    resetting = true;
    wantConnected = false;
    current.demotionHandling = true;
    queueMicrotask(() => {
      void performDemotionReset(current);
    });
    return;
  }
  refreshStatus();
}

async function performDemotionReset(current) {
  stopSession(current);
  let record;
  try {
    const entries = await readJournal();
    const affectedObjectIds = [...new Set(entries.map((entry) => entry.objectId))];
    const affectedObjects = {};
    for (const objectId of affectedObjectIds) {
      const value = readObjectFromDoc(doc, objectId);
      if (value !== null) affectedObjects[objectId] = value;
    }
    record = {
      id: "latest",
      boardId,
      reason: "demoted-role",
      capturedAt: new Date().toISOString(),
      unsavedCount: entries.length,
      affectedObjectIds,
      affectedObjects,
      journal: entries,
    };
    if (failNextRecoveryWrite) {
      failNextRecoveryWrite = false;
      throw new Error("simulated recovery storage failure");
    }
    await writeRecovery(record);
  } catch (error) {
    recoveryError = error instanceof Error ? error.message : String(error);
    current.demotionHandling = false;
    // The provider was stopped before the failed write; never report Saved while
    // unsaved local work is still waiting for a recovery copy.
    current.connected = false;
    current.synced = false;
    current.wsStatus = "disconnected";
    resetting = false;
    refreshStatus();
    return;
  }

  recovery = record;
  banner = {
    visible: true,
    unsavedCount: record.unsavedCount,
    objectIds: record.affectedObjectIds,
  };
  renderBanner();

  const oldPersistence = persistence;
  const oldDoc = doc;
  try {
    await oldPersistence.clearData();
    await deleteIndexedDb(boardDbName);
  } catch {
    // clearData already issues deleteDB; the explicit delete makes completion observable.
  }
  if (journalDb) {
    journalDb.close();
    journalDb = null;
  }
  await deleteIndexedDb(journalDbName);
  journalEntries = [];
  revision = 0;
  demoted = true;
  sessionStorage.setItem(demotedStorageKey, "1");
  try {
    oldDoc.destroy();
  } catch {
    // Document may already be destroyed.
  }

  doc = new Y.Doc();
  persistence = new IndexeddbPersistence(boardDbName, doc);
  await persistence.whenSynced;
  resetCount += 1;
  current.demotionHandling = false;
  resetting = false;
  startSession();
  refreshStatus();
}

function startSession() {
  const current = createSession();
  session = current;
  activeSocket = null;
  const websocket = new HocuspocusProviderWebsocket({
    url: wsUrl,
    autoConnect: false,
    WebSocketPolyfill: CountingWebSocket,
    delay: 100,
    factor: 1.2,
    minDelay: 50,
    maxDelay: 400,
    jitter: false,
    messageReconnectTimeout: 30_000,
  });
  const hocuspocusProvider = new HocuspocusProvider({
    websocketProvider: websocket,
    name: documentName,
    document: doc,
    token,
    awareness: null,
    onAuthenticated: ({ scope }) => handleAuthenticated(current, scope),
    onAuthenticationFailed: () => {
      if (current !== session) return;
      refreshStatus();
    },
    onStatus: ({ status }) => {
      if (current !== session) return;
      current.wsStatus = status;
      current.connected = status === "connected";
      if (status !== "connected") current.synced = false;
      scheduleRefresh();
      if (
        status === "disconnected" &&
        wantConnected &&
        !browserOffline &&
        !resetting &&
        !websocket.shouldConnect
      ) {
        // browser offline set shouldConnect=false before the old socket closed;
        // if the online event raced ahead of that close, reconnect now.
        // Normal connection failures keep shouldConnect=true and use the
        // provider's own backoff retry instead.
        queueMicrotask(() => {
          if (
            current === session &&
            wantConnected &&
            !browserOffline &&
            !resetting &&
            websocket.status === "disconnected" &&
            !websocket.shouldConnect
          ) {
            websocket.connect();
          }
        });
      }
    },
    onConnect: () => {
      if (current !== session) return;
      current.connected = true;
      refreshStatus();
    },
    onSynced: ({ state }) => {
      if (current !== session) return;
      current.synced = state;
      scheduleRefresh();
    },
    onDisconnect: () => {
      if (current !== session) return;
      current.connected = false;
      current.synced = false;
      scheduleRefresh();
    },
  });
  current.websocket = websocket;
  current.provider = hocuspocusProvider;
  hocuspocusProvider.attach();
  if (navigator.onLine && !browserOffline && !resetting) {
    wantConnected = true;
    void websocket.connect();
  }
  return current;
}

function handleBrowserOffline() {
  browserOffline = true;
  wantConnected = false;
  session?.websocket?.disconnect();
  refreshStatus();
}

function handleBrowserOnline() {
  browserOffline = false;
  wantConnected = true;
  refreshStatus();
  if (session?.websocket && session.websocket.status !== "connected") {
    void session.websocket.connect();
  }
}

async function commitLocalOp({ objectId, op, before, after, apply }) {
  assertCanWrite();
  revision += 1;
  const entry = { revision, objectId, op, before, after, at: Date.now() };
  await appendJournal(entry);
  apply();
  refreshStatus();
  return entry;
}

async function patchObject(objectId, field, value) {
  assertCanWrite();
  const object = readObjectFromDoc(doc, objectId);
  if (!object) throw new Error(`Object not found: ${objectId}`);
  const before = { [field]: object[field] === undefined ? null : object[field] };
  const after = { [field]: value };
  return commitLocalOp({
    objectId,
    op: "patch",
    before,
    after,
    apply: () => {
      doc.transact(() => {
        const map = doc.getMap("objects").get(objectId);
        if (!map) throw new Error(`Object not found: ${objectId}`);
        map.set(field, value);
      });
    },
  });
}

async function createObject(object) {
  assertCanWrite();
  if (!object || typeof object.id !== "string" || object.id.length === 0) {
    throw new Error("object.id is required");
  }
  if (readObjectFromDoc(doc, object.id) !== null) {
    throw new Error(`Object already exists: ${object.id}`);
  }
  const after = { ...object };
  return commitLocalOp({
    objectId: object.id,
    op: "create",
    before: null,
    after,
    apply: () => {
      doc.transact(() => {
        const map = new Y.Map();
        for (const [key, value] of Object.entries(object)) map.set(key, value);
        doc.getMap("objects").set(object.id, map);
      });
    },
  });
}

async function deleteObject(objectId) {
  assertCanWrite();
  const before = readObjectFromDoc(doc, objectId);
  if (!before) throw new Error(`Object not found: ${objectId}`);
  return commitLocalOp({
    objectId,
    op: "delete",
    before,
    after: null,
    apply: () => {
      doc.transact(() => {
        doc.getMap("objects").delete(objectId);
      });
    },
  });
}

function duplicateNextUpdate() {
  if (!session) return false;
  session.duplicateNext = true;
  return true;
}

function failNextRecovery() {
  failNextRecoveryWrite = true;
}

async function getStoredBoardState() {
  const database = await openBoardDatabase(boardDbName);
  try {
    if (!database.objectStoreNames.contains("updates")) return { objects: {} };
    const updates = await idbGetAll(database, "updates");
    const replay = new Y.Doc();
    try {
      for (const update of updates) {
        Y.applyUpdate(replay, new Uint8Array(update));
      }
      return { objects: readDocObjects(replay) };
    } finally {
      replay.destroy();
    }
  } finally {
    database.close();
  }
}

function getState() {
  refreshStatus();
  return {
    status: lastStatus,
    statusHistory: [...statusHistory],
    role: initialRole,
    scope: session?.scope ?? null,
    connected: Boolean(session?.connected),
    synced: Boolean(session?.synced),
    sentN: session?.sentN ?? 0,
    ackedN: session?.ackedN ?? 0,
    resetCount,
    banner: banner
      ? {
          visible: banner.visible,
          unsavedCount: banner.unsavedCount,
          objectIds: [...banner.objectIds],
        }
      : null,
    journalCount: journalEntries.length,
    recoveryError,
    clientId: doc?.clientID ?? null,
    online: navigator.onLine && !browserOffline,
    objects: readDocObjects(doc),
  };
}

const spike = {
  ready: false,
  getState,
  patchObject,
  createObject,
  deleteObject,
  duplicateNextUpdate,
  failNextRecovery,
  async getJournal() {
    return readJournal();
  },
  async getRecovery() {
    if (recovery) return recovery;
    return readRecoveryRecord();
  },
  getStoredBoardState,
};

window.__spike = spike;

document.getElementById("download-recovery")?.addEventListener("click", async () => {
  const record = recovery ?? (await readRecoveryRecord());
  if (!record) return;
  const blob = new Blob([JSON.stringify(record, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `mirro-recovery-${boardId}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

async function boot() {
  journalDb = await openDatabase(journalDbName, "entries", "revision");
  journalEntries = await readJournal();
  revision = journalEntries.length > 0 ? journalEntries[journalEntries.length - 1].revision : 0;

  doc = new Y.Doc();
  persistence = new IndexeddbPersistence(boardDbName, doc);
  await persistence.whenSynced;

  window.addEventListener("offline", handleBrowserOffline);
  window.addEventListener("online", handleBrowserOnline);

  browserOffline = !navigator.onLine;
  startSession();
  refreshStatus();
  spike.ready = true;
}

boot().catch((error) => {
  window.__spikeError = error instanceof Error ? error.message : String(error);
  throw error;
});
