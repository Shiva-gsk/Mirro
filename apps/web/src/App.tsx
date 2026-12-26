import { useEffect, useMemo, useState } from "react";
import { createBoardClient, type BoardClient, type RecoveryPayload, type SaveStatus } from "@mirro/crdt-client";
import {
  apiFetch,
  clearStoredToken,
  getStoredToken,
  getWsUrl,
  intakeBoardTokenFromUrl,
  setStoredToken,
} from "./api.js";
import { KonvaBoard, type CanvasTool } from "./canvas/KonvaBoard.js";
import {
  AiPanel,
  applyBoardTemplate,
  CommentsPanel,
  exportBoardPdf,
  exportBoardPng,
  exportBoardSvg,
  SharePanel,
  VersionsPanel,
} from "./panels/RightPanels.js";

interface UserInfo {
  id: string;
  email: string | null;
  display_name: string;
  is_guest: boolean;
}

interface WorkspaceSummary {
  id: string;
  name: string;
  role: string;
}

interface BoardSummary {
  id: string;
  workspace_id: string;
  name: string;
  role: string;
}

function navigate(path: string, setPath: (p: string) => void): void {
  window.history.pushState(null, "", path);
  setPath(window.location.pathname);
}

function ToolIcon({ tool }: { tool: CanvasTool }) {
  const common = {
    width: 18,
    height: 18,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.9,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  switch (tool) {
    case "select":
      return (
        <svg {...common}>
          <path d="M5 3l14 9-7 1.8L9 21z" />
        </svg>
      );
    case "hand":
      return (
        <svg {...common}>
          <path d="M18 11V6a2 2 0 0 0-4 0v4" />
          <path d="M14 10V4a2 2 0 0 0-4 0v6" />
          <path d="M10 10.5V6a2 2 0 0 0-4 0v8" />
          <path d="M6 14v-1a2 2 0 0 0-4 0v2a7 7 0 0 0 7 7h3a7 7 0 0 0 7-7v-4a2 2 0 0 0-4 0" />
        </svg>
      );
    case "sticky":
      return (
        <svg {...common}>
          <path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10l6-6V5a2 2 0 0 0-2-2z" />
          <path d="M15 21v-6h6" />
        </svg>
      );
    case "rect":
      return (
        <svg {...common}>
          <rect x="4" y="5" width="16" height="14" rx="2" />
        </svg>
      );
    case "ellipse":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8" />
        </svg>
      );
    case "text":
      return (
        <svg {...common}>
          <path d="M4 7V4h16v3" />
          <path d="M9 20h6" />
          <path d="M12 4v16" />
        </svg>
      );
    case "connector":
      return (
        <svg {...common}>
          <path d="M5 19L19 5" />
          <path d="M12 5h7v7" />
        </svg>
      );
    case "frame":
      return (
        <svg {...common}>
          <path d="M6 3v18M18 3v18M3 6h18M3 18h18" />
        </svg>
      );
  }
}

function AuthScreen(props: {
  mode: "login" | "register";
  onSuccess: () => void;
  onSwitch: (path: string) => void;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const path = props.mode === "login" ? "/api/auth/login" : "/api/auth/register";
      const body =
        props.mode === "login"
          ? { email, password }
          : { email, password, display_name: displayName };
      const res = await apiFetch<{ token: string }>(path, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setStoredToken(res.token);
      props.onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    }
  };

  return (
    <div className="mirro-auth-card">
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
        <div style={{ width: 28, height: 28, borderRadius: 8, background: "#1a73e8", color: "#fff", display: "grid", placeItems: "center", fontWeight: 700 }}>
          M
        </div>
        <span style={{ fontSize: 18, fontWeight: 600 }}>Mirro</span>
      </div>
      <h1 style={{ margin: "8px 0 20px", fontSize: 22, fontWeight: 600 }}>
        {props.mode === "login" ? "Sign in" : "Create your account"}
      </h1>
      <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {props.mode === "register" && (
          <input
            className="mirro-input"
            type="text"
            placeholder="Display name"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            required
          />
        )}
        <input
          className="mirro-input"
          type="email"
          placeholder="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <input
          className="mirro-input"
          type="password"
          placeholder="Password (min 8 chars)"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        {error && <div style={{ color: "#d93025", fontSize: 13 }}>{error}</div>}
        <button type="submit" className="mirro-btn mirro-btn-primary" style={{ height: 38, marginTop: 4 }}>
          {props.mode === "login" ? "Sign in" : "Create account"}
        </button>
      </form>
      <div style={{ marginTop: 16, fontSize: 13, color: "var(--text-secondary)" }}>
        {props.mode === "login" ? (
          <button
            type="button"
            onClick={() => props.onSwitch("/register")}
            style={{ background: "none", border: 0, color: "#1a73e8", cursor: "pointer", padding: 0, fontWeight: 500 }}
          >
            Create an account
          </button>
        ) : (
          <button
            type="button"
            onClick={() => props.onSwitch("/login")}
            style={{ background: "none", border: 0, color: "#1a73e8", cursor: "pointer", padding: 0, fontWeight: 500 }}
          >
            Sign in instead
          </button>
        )}
      </div>
    </div>
  );
}

function DashboardScreen(props: {
  user: UserInfo;
  onOpenBoard: (boardId: string) => void;
  onLogout: () => void;
}) {
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [selectedWs, setSelectedWs] = useState<string | null>(null);
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [newWsName, setNewWsName] = useState("");
  const [newBoardName, setNewBoardName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const loadWorkspaces = async () => {
    try {
      const res = await apiFetch<{ workspaces: WorkspaceSummary[] }>("/api/workspaces");
      setWorkspaces(res.workspaces);
      if (!selectedWs && res.workspaces[0]) {
        setSelectedWs(res.workspaces[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load workspaces");
    }
  };

  useEffect(() => {
    void loadWorkspaces();
  }, []);

  useEffect(() => {
    if (!selectedWs) {
      setBoards([]);
      return;
    }
    void apiFetch<{ boards: BoardSummary[] }>(`/api/workspaces/${selectedWs}/boards`)
      .then((res) => setBoards(res.boards))
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load boards"));
  }, [selectedWs]);

  const createWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWsName.trim()) return;
    const res = await apiFetch<{ workspace: WorkspaceSummary }>("/api/workspaces", {
      method: "POST",
      body: JSON.stringify({ name: newWsName.trim() }),
    });
    setNewWsName("");
    setSelectedWs(res.workspace.id);
    await loadWorkspaces();
  };

  const createBoard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedWs || !newBoardName.trim()) return;
    const res = await apiFetch<{ board: BoardSummary }>(`/api/workspaces/${selectedWs}/boards`, {
      method: "POST",
      body: JSON.stringify({ name: newBoardName.trim() }),
    });
    setNewBoardName("");
    setBoards((prev) => [res.board, ...prev]);
  };

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg-canvas)" }}>
      <header className="mirro-topbar">
        <div className="mirro-topbar-group">
          <div style={{ width: 28, height: 28, borderRadius: 8, background: "#1a73e8", color: "#fff", display: "grid", placeItems: "center", fontWeight: 700 }}>
            M
          </div>
          <strong style={{ fontSize: 16 }}>Mirro</strong>
        </div>
        <div className="mirro-topbar-group">
          <span className="mirro-badge">{props.user.display_name}</span>
          <button type="button" className="mirro-btn" onClick={props.onLogout}>
            Sign out
          </button>
        </div>
      </header>

      <div style={{ maxWidth: 980, margin: "32px auto", padding: "0 24px" }}>
        {error && <div style={{ color: "#d93025", marginBottom: 12 }}>{error}</div>}
        <div style={{ display: "grid", gridTemplateColumns: "260px 1fr", gap: 24 }}>
          <div className="mirro-card">
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 10, textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Workspaces
            </div>
            <form onSubmit={createWorkspace} style={{ display: "flex", gap: 6, marginBottom: 12 }}>
              <input
                className="mirro-input"
                type="text"
                placeholder="New workspace"
                value={newWsName}
                onChange={(e) => setNewWsName(e.target.value)}
              />
              <button type="submit" className="mirro-btn mirro-btn-primary">Add</button>
            </form>
            <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 4 }}>
              {workspaces.map((ws) => (
                <li key={ws.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedWs(ws.id)}
                    className={`mirro-btn ${ws.id === selectedWs ? "mirro-btn-active" : "mirro-btn-ghost"}`}
                    style={{ width: "100%", justifyContent: "space-between" }}
                  >
                    <span>{ws.name}</span>
                    <span style={{ fontSize: 11, opacity: 0.75 }}>{ws.role}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div>
            {selectedWs ? (
              <>
                <form onSubmit={createBoard} style={{ display: "flex", gap: 8, marginBottom: 16 }}>
                  <input
                    className="mirro-input"
                    type="text"
                    placeholder="New whiteboard name..."
                    value={newBoardName}
                    onChange={(e) => setNewBoardName(e.target.value)}
                  />
                  <button type="submit" className="mirro-btn mirro-btn-primary">
                    New board
                  </button>
                </form>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 14 }}>
                  {boards.map((board) => (
                    <button
                      key={board.id}
                      type="button"
                      onClick={() => props.onOpenBoard(board.id)}
                      className="mirro-card"
                      style={{
                        textAlign: "left",
                        cursor: "pointer",
                        boxShadow: "var(--shadow-sm)",
                        transition: "transform 0.12s ease, box-shadow 0.12s ease",
                      }}
                    >
                      <div style={{ height: 76, borderRadius: 6, background: "#f8f9fa", border: "1px dashed #dadce0", marginBottom: 10 }} />
                      <div style={{ fontWeight: 600, fontSize: 14, color: "var(--text-primary)" }}>{board.name}</div>
                      <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 4 }}>{board.role}</div>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <div className="mirro-card" style={{ color: "var(--text-secondary)" }}>
                Create or select a workspace to view your whiteboards.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ShareAcceptScreen(props: { token: string; onAccepted: (boardId: string) => void }) {
  const [name, setName] = useState("Guest");
  const [error, setError] = useState<string | null>(null);
  const existingToken = getStoredToken();

  const accept = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ token?: string; board_id: string }>(
        `/api/share/${props.token}/accept`,
        {
          method: "POST",
          body: JSON.stringify(existingToken ? {} : { display_name: name }),
        },
      );
      if (res.token) {
        setStoredToken(res.token);
      }
      props.onAccepted(res.board_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to accept share link");
    }
  };

  return (
    <div className="mirro-auth-card">
      <h2 style={{ marginTop: 0 }}>Join Shared Whiteboard</h2>
      <form onSubmit={accept} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {!existingToken && (
          <input
            className="mirro-input"
            type="text"
            placeholder="Your display name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        )}
        {error && <div style={{ color: "#d93025", fontSize: 13 }}>{error}</div>}
        <button type="submit" className="mirro-btn mirro-btn-primary" style={{ height: 38 }}>
          Join Board
        </button>
      </form>
    </div>
  );
}

function BoardScreen(props: { boardId: string; userName?: string; onBack: () => void }) {
  const token = useMemo(() => intakeBoardTokenFromUrl(), [props.boardId]);
  const [boardInfo, setBoardInfo] = useState<{ name: string; role: string } | null>(null);
  const [tool, setTool] = useState<CanvasTool>("select");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [zoom, setZoom] = useState(1);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("Offline");
  const [peersCount, setPeersCount] = useState(0);
  const [unreadCount, setUnreadCount] = useState(0);
  const [recovery, setRecovery] = useState<RecoveryPayload | null>(null);
  const [rightPanel, setRightPanel] = useState<"none" | "comments" | "versions" | "ai" | "share">("none");
  const [client, setClient] = useState<BoardClient | null>(null);

  useEffect(() => {
    if (!token) {
      return;
    }
    let cancelled = false;
    void apiFetch<{ board: { name: string }; role: string }>(`/api/boards/${props.boardId}`, {}, token)
      .then((res) => {
        if (!cancelled) {
          setBoardInfo({ name: res.board.name, role: res.role });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBoardInfo({ name: "Untitled board", role: "editor" });
        }
      });

    const boardClient = createBoardClient({
      boardId: props.boardId,
      wsUrl: getWsUrl(),
      token,
      ...(props.userName ? { userName: props.userName } : {}),
      onRecoveryNeeded: (payload) => {
        setRecovery(payload);
      },
    });
    setClient(boardClient);
    window.dispatchEvent(new CustomEvent("mirro:board-mounted", { detail: boardClient }));

    const unsub = boardClient.subscribe(() => {
      setSaveStatus(boardClient.getSaveStatus());
      setPeersCount(boardClient.getPeers().length);
    });

    const pollNotifications = () => {
      void apiFetch<{ notifications: unknown[] }>("/api/notifications?unread=true", {}, token)
        .then((res) => {
          if (!cancelled) setUnreadCount(res.notifications.length);
        })
        .catch(() => undefined);
    };
    pollNotifications();
    const notifTimer = setInterval(pollNotifications, 5_000);

    return () => {
      cancelled = true;
      clearInterval(notifTimer);
      unsub();
      window.dispatchEvent(new CustomEvent("mirro:board-mounted", { detail: null }));
      boardClient.destroy();
      setClient(null);
    };
  }, [props.boardId, token]);

  if (!token) {
    return (
      <div className="mirro-auth-card">
        Missing authentication token for board.{" "}
        <button type="button" className="mirro-btn" onClick={props.onBack} style={{ marginTop: 12 }}>
          Go home
        </button>
      </div>
    );
  }

  const readOnly = boardInfo?.role === "viewer" || boardInfo?.role === "commenter";
  const tools: Array<{ id: CanvasTool; label: string }> = [
    { id: "select", label: "Select (V)" },
    { id: "hand", label: "Pan (H)" },
    { id: "sticky", label: "Sticky note" },
    { id: "rect", label: "Rectangle" },
    { id: "ellipse", label: "Circle" },
    { id: "text", label: "Text" },
    { id: "connector", label: "Connector" },
    { id: "frame", label: "Frame" },
  ];

  const downloadRecovery = () => {
    if (!recovery) return;
    const blob = new Blob([JSON.stringify(recovery, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mirro-recovery-${props.boardId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const dotColor =
    saveStatus === "Saved" ? "#1e8e3e" : saveStatus === "Saving" ? "#f9ab00" : "#80868b";

  return (
    <div className="mirro-board-shell">
      <header className="mirro-topbar">
        <div className="mirro-topbar-group">
          <button
            type="button"
            className="mirro-btn mirro-btn-ghost"
            onClick={props.onBack}
            title="Back to boards"
            style={{ padding: "0 8px" }}
          >
            ←
          </button>
          <div style={{ width: 24, height: 24, borderRadius: 6, background: "#1a73e8", color: "#fff", display: "grid", placeItems: "center", fontWeight: 700, fontSize: 13 }}>
            M
          </div>
          <span style={{ fontWeight: 600, fontSize: 15 }}>
            {boardInfo?.name ?? "Loading..."}
          </span>
          <span className="mirro-badge">{boardInfo?.role ?? "..."}</span>
          <span data-testid="save-status" className="mirro-badge" style={{ background: "transparent" }}>
            <span className="mirro-status-dot" style={{ background: dotColor }} />
            {saveStatus}
          </span>
        </div>

        <div className="mirro-topbar-group">
          <span data-testid="presence-peer" className="mirro-badge">
            {peersCount} {peersCount === 1 ? "peer" : "peers"}
          </span>
          {!readOnly && (
            <>
              <button
                type="button"
                className="mirro-btn"
                onClick={() => applyBoardTemplate(client, "retro")}
              >
                Retro
              </button>
              <button
                type="button"
                className="mirro-btn"
                onClick={() => applyBoardTemplate(client, "user_journey")}
              >
                Journey
              </button>
            </>
          )}
          <button
            type="button"
            className="mirro-btn"
            onClick={() => exportBoardSvg(client, props.boardId)}
          >
            SVG
          </button>
          <button
            type="button"
            className="mirro-btn"
            onClick={() => exportBoardPng(client, props.boardId)}
          >
            PNG
          </button>
          <button
            type="button"
            className="mirro-btn"
            onClick={() => exportBoardPdf(client)}
          >
            PDF
          </button>
          <button
            type="button"
            className="mirro-btn"
            title="Unread notifications"
            onClick={() => {
              void apiFetch("/api/notifications/read-all", { method: "POST" }, token)
                .then(() => setUnreadCount(0))
                .catch(() => undefined);
            }}
          >
            🔔{unreadCount > 0 ? ` ${unreadCount}` : ""}
          </button>
          <button
            type="button"
            className={`mirro-btn ${rightPanel === "share" ? "mirro-btn-active" : ""}`}
            onClick={() => setRightPanel((p) => (p === "share" ? "none" : "share"))}
          >
            Share
          </button>
          <button
            type="button"
            className={`mirro-btn ${rightPanel === "comments" ? "mirro-btn-active" : ""}`}
            onClick={() => setRightPanel((p) => (p === "comments" ? "none" : "comments"))}
          >
            Comments
          </button>
          <button
            type="button"
            className={`mirro-btn ${rightPanel === "versions" ? "mirro-btn-active" : ""}`}
            onClick={() => setRightPanel((p) => (p === "versions" ? "none" : "versions"))}
          >
            Versions
          </button>
          <button
            type="button"
            className={`mirro-btn ${rightPanel === "ai" ? "mirro-btn-primary" : ""}`}
            onClick={() => setRightPanel((p) => (p === "ai" ? "none" : "ai"))}
          >
            ✦ AI
          </button>
        </div>
      </header>

      {recovery && (
        <div style={{ padding: "8px 16px", background: "#fce8e6", color: "#c5221f", display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 13, zIndex: 28 }}>
          <span>
            Session reset ({recovery.reason}). {recovery.unsavedCount} unsaved change(s) captured.
          </span>
          <button type="button" className="mirro-btn" onClick={downloadRecovery}>
            Download recovery JSON
          </button>
        </div>
      )}

      <main style={{ position: "relative", flex: 1, minHeight: 0 }}>
        <aside className="mirro-dock-left" aria-label="Canvas tools">
          {tools.map((t) => {
            const disabled = readOnly && t.id !== "select" && t.id !== "hand";
            return (
              <button
                key={t.id}
                type="button"
                title={t.label}
                aria-label={t.label}
                data-testid={`tool-${t.id}`}
                disabled={disabled}
                onClick={() => setTool(t.id)}
                className={`mirro-tool-btn ${tool === t.id ? "active" : ""}`}
              >
                <ToolIcon tool={t.id} />
              </button>
            );
          })}
        </aside>

        <div className="mirro-dock-bottom">
          {!readOnly && client && (
            <>
              <button
                type="button"
                className="mirro-btn mirro-btn-ghost"
                title="Undo (Ctrl+Z)"
                onClick={() => client.undo()}
                style={{ height: 30, padding: "0 10px" }}
              >
                ↶ Undo
              </button>
              <button
                type="button"
                className="mirro-btn mirro-btn-ghost"
                title="Redo (Ctrl+Shift+Z)"
                onClick={() => client.redo()}
                style={{ height: 30, padding: "0 10px" }}
              >
                ↷ Redo
              </button>
            </>
          )}
          <button
            type="button"
            className="mirro-btn mirro-btn-ghost"
            style={{ height: 30, padding: "0 8px" }}
            onClick={() => setZoom((z) => Math.max(0.1, Math.round((z - 0.1) * 10) / 10))}
          >
            −
          </button>
          <button
            type="button"
            className="mirro-btn mirro-btn-ghost"
            style={{ height: 30, padding: "0 8px", fontSize: 12 }}
            onClick={() => setZoom(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className="mirro-btn mirro-btn-ghost"
            style={{ height: 30, padding: "0 8px" }}
            onClick={() => setZoom((z) => Math.min(4, Math.round((z + 0.1) * 10) / 10))}
          >
            +
          </button>
        </div>

        {client && (
          <KonvaBoard
            client={client}
            tool={tool}
            onToolChange={setTool}
            readOnly={readOnly}
            selectedIds={selectedIds}
            onSelectionChange={setSelectedIds}
            zoom={zoom}
            onZoomChange={setZoom}
          />
        )}

        {rightPanel !== "none" && (
          <aside className="mirro-right-panel">
            <div className="mirro-right-panel-header">
              <span style={{ textTransform: "capitalize" }}>{rightPanel}</span>
              <button
                type="button"
                className="mirro-btn mirro-btn-ghost"
                style={{ height: 28, padding: "0 8px" }}
                onClick={() => setRightPanel("none")}
              >
                ✕
              </button>
            </div>
            <div className="mirro-right-panel-body">
              {rightPanel === "share" && (
                <SharePanel boardId={props.boardId} isOwner={boardInfo?.role === "owner"} />
              )}
              {rightPanel === "comments" && (
                <CommentsPanel boardId={props.boardId} readOnly={readOnly} selectedIds={selectedIds} />
              )}
              {rightPanel === "versions" && (
                <VersionsPanel boardId={props.boardId} readOnly={readOnly} />
              )}
              {rightPanel === "ai" && (
                <AiPanel boardId={props.boardId} client={client} readOnly={readOnly} selectedIds={selectedIds} />
              )}
            </div>
          </aside>
        )}
      </main>
    </div>
  );
}

export function App() {
  const [path, setPath] = useState(() => window.location.pathname);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);

  const loadMe = async () => {
    const token = getStoredToken();
    if (!token) {
      setUser(null);
      setCheckingAuth(false);
      return;
    }
    try {
      const res = await apiFetch<{ user: UserInfo }>("/api/me");
      setUser(res.user);
    } catch {
      setUser(null);
    } finally {
      setCheckingAuth(false);
    }
  };

  useEffect(() => {
    void loadMe();
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  if (path.startsWith("/b/")) {
    const boardId = path.slice("/b/".length);
    return (
      <BoardScreen
        boardId={boardId}
        {...(user?.display_name ? { userName: user.display_name } : {})}
        onBack={() => navigate("/", setPath)}
      />
    );
  }

  if (path.startsWith("/s/")) {
    const shareToken = path.slice("/s/".length);
    return (
      <ShareAcceptScreen
        token={shareToken}
        onAccepted={(boardId) => navigate(`/b/${boardId}`, setPath)}
      />
    );
  }

  if (path === "/register") {
    return (
      <AuthScreen
        mode="register"
        onSuccess={() => {
          void loadMe();
          navigate("/", setPath);
        }}
        onSwitch={(next) => navigate(next, setPath)}
      />
    );
  }

  if (path === "/login" || (!checkingAuth && !user)) {
    return (
      <AuthScreen
        mode="login"
        onSuccess={() => {
          void loadMe();
          navigate("/", setPath);
        }}
        onSwitch={(next) => navigate(next, setPath)}
      />
    );
  }

  if (checkingAuth || !user) {
    return <div style={{ padding: 32 }}>Loading...</div>;
  }

  return (
    <DashboardScreen
      user={user}
      onOpenBoard={(boardId) => navigate(`/b/${boardId}`, setPath)}
      onLogout={() => {
        void apiFetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
        clearStoredToken();
        setUser(null);
        navigate("/login", setPath);
      }}
    />
  );
}
