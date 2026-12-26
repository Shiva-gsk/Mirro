import type { BoardClient } from "@mirro/crdt-client";
import { subscribeBoardMounted } from "../boardMount.js";

const EVAL_BADGE_TEXT = "Evaluation mode";
const BOARD_OBJECTS_TESTID = "board-objects";
const EVAL_GLOBAL_KEY = "__mirro" as const;

export type EvalConnectionState = "connecting" | "connected" | "offline";

export interface EvalHooks {
  getObjects(): unknown[];
  connection(): EvalConnectionState;
  unsyncedCount(): number;
  createSticky(input: { x: number; y: number; text: string }): void;
  patch(id: string, fields: Record<string, unknown>): void;
  peers(): unknown[];
}

declare global {
  interface Window {
    __mirro?: EvalHooks;
  }
}

let activeClient: BoardClient | null = null;
let mirrorList: HTMLUListElement | null = null;
let rafScheduled = false;
let unsubscribeClient: (() => void) | null = null;
let unsubscribeMount: (() => void) | null = null;

function boardNotLoaded(): never {
  throw new Error("Board is not loaded; eval hooks are only available on a mounted board");
}

function renderMirror(): void {
  rafScheduled = false;
  if (!mirrorList) {
    return;
  }
  const objects = activeClient ? activeClient.getObjects() : [];
  const fragment = document.createDocumentFragment();
  for (const obj of objects) {
    const li = document.createElement("li");
    li.dataset.objectId = obj.id;
    li.dataset.type = obj.type;
    li.dataset.x = String(obj.x);
    li.dataset.y = String(obj.y);
    li.dataset.w = String(obj.w);
    li.dataset.h = String(obj.h);
    li.textContent = obj.text;
    fragment.append(li);
  }
  mirrorList.replaceChildren(fragment);
}

function scheduleMirrorRender(): void {
  if (rafScheduled || !mirrorList) {
    return;
  }
  rafScheduled = true;
  requestAnimationFrame(renderMirror);
}

function generateClientObjectId(): string {
  const random = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  return `obj_${random}`;
}

function createEvalHooks(): EvalHooks {
  return {
    getObjects: () => (activeClient ? activeClient.getObjects() : []),
    connection: () => (activeClient ? activeClient.getConnectionState() : "offline"),
    unsyncedCount: () => (activeClient ? activeClient.getUnsyncedCount() : 0),
    createSticky: ({ x, y, text }) => {
      if (!activeClient) {
        boardNotLoaded();
      }
      const existing = activeClient.getObjects();
      const maxZ = existing.reduce((acc, item) => Math.max(acc, item.z), 0);
      activeClient.createObject({
        id: generateClientObjectId(),
        type: "sticky",
        x,
        y,
        w: 200,
        h: 160,
        z: maxZ + 1,
        text,
      });
    },
    patch: (id, fields) => {
      if (!activeClient) {
        boardNotLoaded();
      }
      activeClient.patchObject(id, fields);
    },
    peers: () => (activeClient ? activeClient.getPeers() : []),
  };
}

function installEvalSurface(): void {
  const badge = document.createElement("div");
  badge.dataset.testid = "eval-mode-badge";
  badge.textContent = EVAL_BADGE_TEXT;
  badge.style.position = "fixed";
  badge.style.right = "8px";
  badge.style.bottom = "8px";
  badge.style.zIndex = "9999";
  badge.style.padding = "4px 8px";
  badge.style.borderRadius = "4px";
  badge.style.background = "#111827";
  badge.style.color = "#ffffff";
  badge.style.font = "12px sans-serif";
  document.body.append(badge);

  const mirror = document.createElement("ul");
  mirror.dataset.testid = BOARD_OBJECTS_TESTID;
  mirror.hidden = true;
  document.body.append(mirror);
  mirrorList = mirror;

  window[EVAL_GLOBAL_KEY] = createEvalHooks();

  unsubscribeMount?.();
  unsubscribeMount = subscribeBoardMounted((client) => {
    unsubscribeClient?.();
    unsubscribeClient = null;
    activeClient = client;
    if (activeClient) {
      unsubscribeClient = activeClient.subscribe(scheduleMirrorRender);
    }
    scheduleMirrorRender();
  });
}

async function backendEvalModeEnabled(): Promise<boolean> {
  const apiBase = typeof import.meta.env.VITE_API_BASE === "string" ? import.meta.env.VITE_API_BASE : "";
  try {
    const response = await fetch(`${apiBase}/api/config`, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      return false;
    }
    const config = (await response.json()) as { eval_mode?: unknown };
    return config.eval_mode === true;
  } catch {
    return false;
  }
}

/**
 * Runtime gate (ui-spec §4 rule 2): even an eval-enabled build activates hooks
 * only when the backend reports eval_mode: true.
 */
export async function activateEvalHooks(): Promise<boolean> {
  if (!(await backendEvalModeEnabled())) {
    console.warn("[evalHooks] backend eval_mode is false or unavailable; evaluation hooks stay inactive");
    return false;
  }
  installEvalSurface();
  return true;
}
