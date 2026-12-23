const EVAL_GLOBAL_KEY = "__mirro";

function installBadge(badgeText) {
  const badge = document.createElement("div");
  badge.dataset.testid = "eval-mode-badge";
  badge.textContent = badgeText;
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
}

function installMirror() {
  const mirror = document.createElement("ul");
  mirror.dataset.testid = "board-objects";
  mirror.hidden = true;
  document.body.append(mirror);
  return mirror;
}

export function activateEvalMode(api) {
  installBadge(api.badgeText);
  installMirror();

  window[EVAL_GLOBAL_KEY] = {
    getObjects: () =>
      api.getObjects().map((object) => ({
        id: object.id,
        type: "sticky",
        x: 0,
        y: 0,
        w: 200,
        h: 120,
        z: 1,
        text: object.text,
      })),
    connection: () => {
      const connection = api.getConnection();
      if (connection === "connected") return "connected";
      if (connection === "connecting") return "connecting";
      return "offline";
    },
    unsyncedCount: () => api.getUnsyncedCount(),
    createSticky: (input) => api.createSticky(input),
    patch: (id, fields) => api.patch(id, fields),
    peers: () => api.peers(),
  };
}

export function updateEvalMirror({ objects, connection, pendingCount }) {
  const mirror = document.querySelector('[data-testid="board-objects"]');
  if (!mirror) return;
  mirror.dataset.connection = connection;
  mirror.dataset.pendingCount = String(pendingCount);
  mirror.replaceChildren();
  for (const object of objects) {
    const item = document.createElement("li");
    item.dataset.id = object.id;
    item.dataset.status = object.status;
    item.textContent = object.text;
    mirror.append(item);
  }
}
