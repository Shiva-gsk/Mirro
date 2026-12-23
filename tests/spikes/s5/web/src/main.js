import "./style.css";

const EVAL_BADGE = "Evaluation mode";
const apiBase = typeof import.meta.env.VITE_API_BASE === "string" ? import.meta.env.VITE_API_BASE : "";
const wsUrl = typeof import.meta.env.VITE_REALTIME_URL === "string" ? import.meta.env.VITE_REALTIME_URL : "";
const evalBuild = import.meta.env.VITE_EVAL_MODE === "true";

const state = {
  ready: false,
  connection: "connecting",
  authenticated: false,
  serverObjects: new Map(),
  pending: new Map(),
  token: null,
  config: null,
  ws: null,
  reconnectAttempts: 0,
  reconnectTimer: null,
  statusHistory: [],
  lastHistoryKey: "",
  evalModule: null,
  evalActive: false,
  lastError: null,
  connectedSince: null,
  syncStep2Waiter: null,
};

const connectionLabels = {
  connecting: "Connecting",
  connected: "Connected",
  offline: "Offline",
};

function listObjects() {
  const ids = new Set([...state.serverObjects.keys(), ...state.pending.keys()]);
  return [...ids]
    .sort()
    .map((id) => {
      const pending = state.pending.get(id);
      const server = state.serverObjects.get(id);
      const value = pending ?? server;
      return { id, text: value.text, status: pending ? "Saving" : "Saved" };
    });
}

function saveStatus() {
  if (state.pending.size > 0) return "Saving";
  return state.connection === "connected" ? "Saved" : "Offline";
}

function updateEvalMirror() {
  if (state.evalModule && state.evalActive) {
    state.evalModule.updateEvalMirror({
      objects: listObjects(),
      connection: state.connection,
      pendingCount: state.pending.size,
    });
  }
}

function render() {
  const connectionElement = document.getElementById("connection");
  const saveElement = document.getElementById("save-status");
  const errorElement = document.getElementById("error");
  const objectsElement = document.getElementById("objects");
  if (!connectionElement || !saveElement || !errorElement || !objectsElement) return;

  const label = connectionLabels[state.connection] ?? state.connection;
  connectionElement.textContent = label;
  saveElement.textContent = saveStatus();

  if (state.lastError) {
    errorElement.hidden = false;
    errorElement.textContent = `Error: ${state.lastError}`;
  } else {
    errorElement.hidden = true;
    errorElement.textContent = "";
  }

  objectsElement.replaceChildren();
  for (const object of listObjects()) {
    const item = document.createElement("li");
    item.dataset.objectId = object.id;
    const text = document.createElement("span");
    text.textContent = object.text;
    const badge = document.createElement("span");
    badge.className = "save-state";
    badge.textContent = object.status;
    item.append(text, badge);
    objectsElement.append(item);
  }

  const historyKey = `${state.connection}|${saveStatus()}`;
  if (state.ready && historyKey !== state.lastHistoryKey) {
    state.lastHistoryKey = historyKey;
    state.statusHistory.push({
      at: Date.now(),
      connection: state.connection,
      saveStatus: saveStatus(),
    });
  }
  updateEvalMirror();
}

function setConnection(next) {
  if (state.connection === next) {
    render();
    return;
  }
  state.connection = next;
  render();
}

function sendJson(message) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
  state.ws.send(JSON.stringify(message));
  return true;
}

function rejectSyncWaiter(error) {
  if (state.syncStep2Waiter) {
    const waiter = state.syncStep2Waiter;
    state.syncStep2Waiter = null;
    clearTimeout(waiter.timer);
    waiter.reject(error);
  }
}

function scheduleReconnect() {
  if (state.reconnectTimer) return;
  const delay = Math.min(5000, Math.round(500 * 1.6 ** state.reconnectAttempts));
  state.reconnectAttempts += 1;
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    connect();
  }, delay);
}

function connect() {
  if (!state.token || !wsUrl) {
    state.lastError = !wsUrl ? "VITE_REALTIME_URL is required" : "session_unavailable";
    setConnection("offline");
    render();
    return;
  }
  setConnection("connecting");
  let ws;
  try {
    ws = new WebSocket(wsUrl);
  } catch {
    state.lastError = "websocket_connect_failed";
    setConnection("offline");
    scheduleReconnect();
    return;
  }
  state.ws = ws;

  ws.addEventListener("open", () => {
    if (state.ws !== ws) return;
    sendJson({ type: "auth", token: state.token });
  });

  ws.addEventListener("message", (event) => {
    if (state.ws !== ws) return;
    let message;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;

    if (message.type === "sync") {
      state.serverObjects = new Map(
        (message.objects ?? []).map((object) => [object.id, { id: object.id, text: object.text }]),
      );
      state.authenticated = true;
      state.reconnectAttempts = 0;
      state.lastError = null;
      state.connectedSince = Date.now();
      for (const pending of state.pending.values()) {
        sendJson({ type: "add", id: pending.id, text: pending.text });
      }
      setConnection("connected");
      render();
      return;
    }
    if (message.type === "object" && message.object && typeof message.object.id === "string") {
      state.serverObjects.set(message.object.id, {
        id: message.object.id,
        text: String(message.object.text ?? ""),
      });
      render();
      return;
    }
    if (message.type === "saved" && typeof message.id === "string") {
      const pending = state.pending.get(message.id);
      if (pending) {
        state.serverObjects.set(pending.id, { id: pending.id, text: pending.text });
        state.pending.delete(pending.id);
      }
      render();
      return;
    }
    if (message.type === "sync-step2-ack") {
      if (state.syncStep2Waiter) {
        const waiter = state.syncStep2Waiter;
        state.syncStep2Waiter = null;
        clearTimeout(waiter.timer);
        waiter.resolve({ bytes: message.bytes });
      }
      return;
    }
    if (message.type === "error") {
      state.lastError = String(message.error ?? "server_error");
      render();
    }
  });

  ws.addEventListener("close", () => {
    if (state.ws !== ws) return;
    state.ws = null;
    state.authenticated = false;
    state.connectedSince = null;
    rejectSyncWaiter(new Error("connection_closed"));
    setConnection("offline");
    scheduleReconnect();
  });

  ws.addEventListener("error", () => {
    if (state.ws === ws) state.lastError = "websocket_error";
    render();
  });
}

function addObject(id, text) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/u.test(id)) {
    throw new Error("invalid_object_id");
  }
  if (typeof text !== "string" || text.length > 2000) {
    throw new Error("invalid_object_text");
  }
  const object = { id, text };
  state.pending.set(id, object);
  render();
  if (state.connection === "connected" && state.authenticated) {
    sendJson({ type: "add", id, text });
  }
  return object;
}

function sendSyncStep2(payload) {
  if (typeof payload !== "string") return Promise.reject(new Error("payload_required"));
  if (!state.authenticated || !state.ws || state.ws.readyState !== WebSocket.OPEN) {
    return Promise.reject(new Error("not_connected"));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (state.syncStep2Waiter) {
        state.syncStep2Waiter = null;
        reject(new Error("sync_step2_timeout"));
      }
    }, 20_000);
    state.syncStep2Waiter = { resolve, reject, timer };
    sendJson({ type: "sync-step2", payload });
  });
}

const spike = {
  getState() {
    return {
      ready: state.ready,
      connection: state.connection,
      connectionLabel: connectionLabels[state.connection],
      saveStatus: saveStatus(),
      wsUrl,
      apiBase,
      evalBuild,
      evalActive: state.evalActive,
      config: state.config,
      tokenPresent: Boolean(state.token),
      reconnectAttempts: state.reconnectAttempts,
      statusHistory: state.statusHistory.map((entry) => ({ ...entry })),
      objects: listObjects(),
      pending: [...state.pending.values()],
      lastError: state.lastError,
      connectedSince: state.connectedSince,
    };
  },
  addObject,
  sendSyncStep2,
};

window.__s5 = spike;

async function activateEvalIfNeeded() {
  if (!evalBuild || state.config?.eval_mode !== true) return;
  const evalModule = await import("./eval.js");
  evalModule.activateEvalMode({
    badgeText: EVAL_BADGE,
    getObjects: () => listObjects(),
    getConnection: () => state.connection,
    getUnsyncedCount: () => state.pending.size,
    createSticky: ({ text }) =>
      addObject(`eval-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, String(text ?? "")),
    patch: (id, fields) => {
      const existing = state.serverObjects.get(id) ?? state.pending.get(id);
      if (existing && typeof fields?.text === "string") addObject(id, fields.text);
    },
    peers: () => [],
  });
  state.evalModule = evalModule;
  state.evalActive = true;
  updateEvalMirror();
}

async function boot() {
  render();
  try {
    const configResponse = await fetch(`${apiBase}/api/config`, {
      headers: { Accept: "application/json" },
    });
    if (configResponse.ok) {
      state.config = await configResponse.json();
    }
  } catch {
    state.config = null;
  }
  await activateEvalIfNeeded();

  let token = new URLSearchParams(location.search).get("token");
  if (!token) {
    try {
      const response = await fetch(`${apiBase}/api/eval/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (response.ok) {
        const session = await response.json();
        token = typeof session.owner_token === "string" ? session.owner_token : null;
      }
    } catch {
      token = null;
    }
  }
  state.token = token;
  state.ready = true;
  if (!state.token) {
    state.lastError = "session_unavailable";
    setConnection("offline");
    render();
    return;
  }
  connect();
}

document.getElementById("add-form")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const input = document.getElementById("object-text");
  if (!(input instanceof HTMLInputElement)) return;
  const text = input.value.trim();
  if (!text) return;
  const id = `obj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  addObject(id, text);
  input.value = "";
});

boot().catch((error) => {
  state.lastError = error instanceof Error ? error.message : String(error);
  state.ready = true;
  setConnection("offline");
  render();
});
