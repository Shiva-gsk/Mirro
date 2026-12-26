import { HocuspocusProvider } from "@hocuspocus/provider";
import {
  safeRead,
  type BoardObject,
  type BoardObjectPatch,
} from "@mirro/board-schema";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { createCountingWebSocketClass, parseOutgoingSyncHeader } from "./envelope.js";

export { createCountingWebSocketClass, parseOutgoingSyncHeader };
export type { Doc } from "yjs";

export type SaveStatus = "Saved" | "Saving" | "Offline";
export type ConnectionState = "connecting" | "connected" | "offline";

export interface PeerPresence {
  clientId: number;
  userId?: string;
  name?: string;
  color?: string;
  cursor?: { x: number; y: number } | null;
  selectedIds?: string[];
}

export interface RecoveryPayload {
  boardId: string;
  reason: string;
  savedAt: string;
  unsavedCount: number;
  objects: BoardObject[];
}

export function createUndoManager(doc: Y.Doc, localOrigin: unknown): Y.UndoManager {
  return new Y.UndoManager(doc.getMap("objects"), {
    trackedOrigins: new Set([localOrigin]),
    captureTimeout: 400,
  });
}

export function readBoardObjects(doc: Y.Doc): BoardObject[] {
  const objectsMap = doc.getMap("objects");
  const raw: unknown[] = [];
  objectsMap.forEach((value) => {
    if (value instanceof Y.Map) {
      raw.push(value.toJSON());
    }
  });
  return safeRead(raw, { includeDeleted: false });
}

function writeStyleMap(target: Y.Map<unknown>, style: Record<string, unknown>): void {
  let styleMap = target.get("style");
  if (!(styleMap instanceof Y.Map)) {
    styleMap = new Y.Map<unknown>();
    target.set("style", styleMap);
  }
  const st = styleMap as Y.Map<unknown>;
  for (const [k, v] of Object.entries(style)) {
    if (v === undefined) {
      st.delete(k);
    } else {
      st.set(k, v);
    }
  }
}

export function writeBoardObject(
  doc: Y.Doc,
  obj: BoardObject,
  origin?: unknown,
): void {
  doc.transact(() => {
    const objectsMap = doc.getMap("objects");
    let yObj = objectsMap.get(obj.id);
    if (!(yObj instanceof Y.Map)) {
      yObj = new Y.Map<unknown>();
      objectsMap.set(obj.id, yObj);
    }
    const target = yObj as Y.Map<unknown>;
    for (const [key, value] of Object.entries(obj)) {
      if (value === undefined) {
        continue;
      }
      if (key === "style" && typeof value === "object" && value !== null) {
        writeStyleMap(target, value as Record<string, unknown>);
      } else {
        target.set(key, value);
      }
    }
  }, origin);
}

export function patchBoardObject(
  doc: Y.Doc,
  id: string,
  patch: BoardObjectPatch,
  origin?: unknown,
): boolean {
  let updated = false;
  doc.transact(() => {
    const objectsMap = doc.getMap("objects");
    const yObj = objectsMap.get(id);
    if (!(yObj instanceof Y.Map) || yObj.get("deleted") === true) {
      return;
    }
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) {
        continue;
      }
      if (key === "style" && typeof value === "object" && value !== null) {
        writeStyleMap(yObj, value as Record<string, unknown>);
      } else {
        yObj.set(key, value);
      }
    }
    updated = true;
  }, origin);
  return updated;
}

export function deleteBoardObject(
  doc: Y.Doc,
  id: string,
  origin?: unknown,
): boolean {
  let deleted = false;
  doc.transact(() => {
    const objectsMap = doc.getMap("objects");
    const yObj = objectsMap.get(id);
    if (!(yObj instanceof Y.Map) || yObj.get("deleted") === true) {
      return;
    }
    yObj.set("deleted", true);
    yObj.set("deletedAt", Date.now());
    deleted = true;
  }, origin);
  return deleted;
}

export interface BoardClientOptions {
  boardId: string;
  wsUrl: string;
  token: string;
  userId?: string;
  userName?: string;
  userColor?: string;
  onRecoveryNeeded?: (recovery: RecoveryPayload) => void;
}

export interface BoardClient {
  readonly boardId: string;
  readonly localOrigin: object;
  getDoc(): Y.Doc;
  getUndoManager(): Y.UndoManager;
  getObjects(): BoardObject[];
  getSaveStatus(): SaveStatus;
  getConnectionState(): ConnectionState;
  getUnsyncedCount(): number;
  getPeers(): PeerPresence[];
  createObject(obj: BoardObject): void;
  patchObject(id: string, patch: BoardObjectPatch): boolean;
  deleteObject(id: string): boolean;
  undo(): void;
  redo(): void;
  setPresence(presence: { cursor?: { x: number; y: number } | null; selectedIds?: string[] }): void;
  subscribe(listener: () => void): () => void;
  destroy(): void;
}

export function createBoardClient(options: BoardClientOptions): BoardClient {
  const { boardId, wsUrl, token } = options;
  const localOrigin = { source: "local-client" };
  const listeners = new Set<() => void>();

  let doc = new Y.Doc();
  let undoManager = createUndoManager(doc, localOrigin);
  let idb: IndexeddbPersistence | null = null;
  let provider: HocuspocusProvider | null = null;
  let sessionGen = 0;
  let sentN = 0;
  let ackedN = 0;
  let synced = false;
  let readonly = false;
  let status: "connecting" | "connected" | "disconnected" = "connecting";
  let destroyed = false;

  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const getSaveStatus = (): SaveStatus => {
    if (status !== "connected") {
      return "Offline";
    }
    if (synced && (readonly || ackedN >= sentN)) {
      return "Saved";
    }
    return "Saving";
  };

  const getConnectionState = (): ConnectionState => {
    if (status === "connected") {
      return "connected";
    }
    if (status === "connecting") {
      return "connecting";
    }
    return "offline";
  };

  const attachDocListeners = (targetDoc: Y.Doc) => {
    targetDoc.on("update", () => {
      notify();
    });
  };

  const startSession = (resetLocalDoc: boolean) => {
    if (destroyed) {
      return;
    }
    sessionGen += 1;
    const myGen = sessionGen;

    if (provider) {
      provider.destroy();
      provider = null;
    }
    if (idb) {
      void idb.destroy();
      idb = null;
    }

    if (resetLocalDoc) {
      doc.destroy();
      doc = new Y.Doc();
      undoManager = createUndoManager(doc, localOrigin);
    }
    attachDocListeners(doc);

    sentN = 0;
    ackedN = 0;
    synced = false;
    readonly = false;
    status = "connecting";

    if ("indexedDB" in globalThis && (globalThis as { indexedDB?: unknown }).indexedDB !== undefined) {
      idb = new IndexeddbPersistence(`mirro:board:${boardId}`, doc);
    }

    const CountingWS = createCountingWebSocketClass(() => {
      if (myGen === sessionGen) {
        sentN += 1;
        notify();
      }
    });

    provider = new HocuspocusProvider({
      url: wsUrl,
      name: `board:${boardId}`,
      document: doc,
      token,
      WebSocketPolyfill: CountingWS,
      onStatus: ({ status: nextStatus }) => {
        if (myGen !== sessionGen) {
          return;
        }
        status = nextStatus;
        if (nextStatus === "disconnected") {
          synced = false;
          readonly = false;
          sentN = 0;
          ackedN = 0;
        }
        notify();
      },
      onAuthenticated: ({ scope }) => {
        if (myGen !== sessionGen) {
          return;
        }
        readonly = scope === "readonly";
        notify();
      },
      onSynced: ({ state }) => {
        if (myGen !== sessionGen) {
          return;
        }
        synced = state;
        notify();
      },
      onStateless: ({ payload }) => {
        if (myGen !== sessionGen) {
          return;
        }
        try {
          const parsed = JSON.parse(payload) as { type?: string; n?: number };
          if (parsed.type === "saved" && typeof parsed.n === "number" && parsed.n > ackedN) {
            ackedN = parsed.n;
            notify();
          }
        } catch {
          // Ignore malformed stateless payloads
        }
      },
      onAwarenessChange: () => {
        if (myGen === sessionGen) {
          notify();
        }
      },
      onClose: ({ event }) => {
        if (myGen !== sessionGen || destroyed) {
          return;
        }
        const code = event.code;
        if (code === 4400 || code === 4001) {
          // Rejection or role demotion: save recovery copy, clear local IDB, start fresh Y.Doc
          sessionGen += 1;
          const recovery: RecoveryPayload = {
            boardId,
            reason: event.reason || (code === 4001 ? "role-changed" : "rejected"),
            savedAt: new Date().toISOString(),
            unsavedCount: Math.max(0, sentN - ackedN),
            objects: readBoardObjects(doc),
          };
          options.onRecoveryNeeded?.(recovery);
          if (idb) {
            void idb.clearData();
          }
          startSession(true);
        } else if (code === 4409) {
          // Missing dependencies: keep doc and reconnect
          sentN = 0;
          ackedN = 0;
          synced = false;
        }
      },
    });

    if (options.userName || options.userId) {
      provider.setAwarenessField("user", {
        userId: options.userId,
        name: options.userName ?? "User",
        color: options.userColor ?? "#2563eb",
      });
    }
  };

  startSession(false);

  return {
    boardId,
    localOrigin,
    getDoc: () => doc,
    getUndoManager: () => undoManager,
    getObjects: () => readBoardObjects(doc),
    getSaveStatus,
    getConnectionState,
    getUnsyncedCount: () => (readonly ? 0 : Math.max(0, sentN - ackedN)),
    getPeers: () => {
      const awareness = provider?.awareness;
      if (!awareness) {
        return [];
      }
      const peers: PeerPresence[] = [];
      awareness.getStates().forEach((state, clientId) => {
        if (clientId === doc.clientID) {
          return;
        }
        const user = (state.user ?? {}) as { userId?: string; name?: string; color?: string };
        peers.push({
          clientId,
          ...(user.userId ? { userId: user.userId } : {}),
          ...(user.name ? { name: user.name } : {}),
          ...(user.color ? { color: user.color } : {}),
          cursor: (state.cursor as { x: number; y: number } | null | undefined) ?? null,
          ...(Array.isArray(state.selectedIds)
            ? { selectedIds: state.selectedIds as string[] }
            : {}),
        });
      });
      return peers;
    },
    createObject: (obj) => {
      writeBoardObject(doc, obj, localOrigin);
    },
    patchObject: (id, patch) => patchBoardObject(doc, id, patch, localOrigin),
    deleteObject: (id) => deleteBoardObject(doc, id, localOrigin),
    undo: () => {
      undoManager.undo();
    },
    redo: () => {
      undoManager.redo();
    },
    setPresence: (presence) => {
      if (!provider?.awareness) {
        return;
      }
      if (presence.cursor !== undefined) {
        provider.awareness.setLocalStateField("cursor", presence.cursor);
      }
      if (presence.selectedIds !== undefined) {
        provider.awareness.setLocalStateField("selectedIds", presence.selectedIds);
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    destroy: () => {
      destroyed = true;
      sessionGen += 1;
      undoManager.destroy();
      provider?.destroy();
      void idb?.destroy();
      doc.destroy();
      listeners.clear();
    },
  };
}
