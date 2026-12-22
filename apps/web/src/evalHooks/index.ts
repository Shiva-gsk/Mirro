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

function boardNotLoaded(): never {
  throw new Error("Board is not loaded; eval hooks are only available on a mounted board");
}

function createEvalHooks(): EvalHooks {
  return {
    getObjects: () => [],
    connection: () => "offline",
    unsyncedCount: () => 0,
    createSticky: () => boardNotLoaded(),
    patch: () => boardNotLoaded(),
    peers: () => [],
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

  window[EVAL_GLOBAL_KEY] = createEvalHooks();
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
