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
  exportBoardSvg,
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
    <div style={{ maxWidth: 380, margin: "80px auto", padding: 24, fontFamily: "sans-serif", border: "1px solid #e2e8f0", borderRadius: 8 }}>
      <h1 style={{ marginTop: 0 }}>{props.mode === "login" ? "Sign in to Mirro" : "Create Mirro account"}</h1>
      <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {props.mode === "register" && (
          <input
            type="text"
            placeholder="Display name"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            required
            style={{ padding: 8 }}
          />
        )}
        <input
          type="email"
          placeholder="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          style={{ padding: 8 }}
        />
        <input
          type="password"
          placeholder="Password (min 8 chars)"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          style={{ padding: 8 }}
        />
        {error && <div style={{ color: "#dc2626", fontSize: 13 }}>{error}</div>}
        <button type="submit" style={{ padding: 10, background: "#2563eb", color: "#fff", border: 0, borderRadius: 6, cursor: "pointer" }}>
          {props.mode === "login" ? "Sign in" : "Register"}
        </button>
      </form>
      <div style={{ marginTop: 12, fontSize: 13 }}>
        {props.mode === "login" ? (
          <button type="button" onClick={() => props.onSwitch("/register")} style={{ background: "none", border: 0, color: "#2563eb", cursor: "pointer", padding: 0 }}>
            Need an account? Register
          </button>
        ) : (
          <button type="button" onClick={() => props.onSwitch("/login")} style={{ background: "none", border: 0, color: "#2563eb", cursor: "pointer", padding: 0 }}>
            Already have an account? Sign in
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
    <div style={{ maxWidth: 900, margin: "40px auto", padding: 24, fontFamily: "sans-serif" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 24 }}>
        <h1 style={{ margin: 0 }}>Mirro Workspaces</h1>
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <span>{props.user.display_name}</span>
          <button type="button" onClick={props.onLogout} style={{ padding: "6px 12px" }}>Logout</button>
        </div>
      </div>
      {error && <div style={{ color: "#dc2626", marginBottom: 12 }}>{error}</div>}
      <div style={{ display: "grid", gridTemplateColumns: "260px 1fr", gap: 24 }}>
        <div>
          <form onSubmit={createWorkspace} style={{ display: "flex", gap: 6, marginBottom: 12 }}>
            <input
              type="text"
              placeholder="New workspace"
              value={newWsName}
              onChange={(e) => setNewWsName(e.target.value)}
              style={{ flex: 1, padding: 6 }}
            />
            <button type="submit">Add</button>
          </form>
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {workspaces.map((ws) => (
              <li key={ws.id}>
                <button
                  type="button"
                  onClick={() => setSelectedWs(ws.id)}
                  style={{
                    width: "100%",
                    textAlign: "left",
                    padding: "8px 10px",
                    marginBottom: 4,
                    background: ws.id === selectedWs ? "#dbeafe" : "#f8fafc",
                    border: "1px solid #e2e8f0",
                    borderRadius: 4,
                    cursor: "pointer",
                  }}
                >
                  {ws.name} ({ws.role})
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
                  type="text"
                  placeholder="New board name"
                  value={newBoardName}
                  onChange={(e) => setNewBoardName(e.target.value)}
                  style={{ flex: 1, padding: 8 }}
                />
                <button type="submit" style={{ padding: "8px 14px" }}>Create board</button>
              </form>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 12 }}>
                {boards.map((board) => (
                  <button
                    key={board.id}
                    type="button"
                    onClick={() => props.onOpenBoard(board.id)}
                    style={{
                      padding: 16,
                      textAlign: "left",
                      background: "#ffffff",
                      border: "1px solid #cbd5e1",
                      borderRadius: 8,
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ fontWeight: 600 }}>{board.name}</div>
                    <div style={{ fontSize: 12, color: "#64748b", marginTop: 4 }}>{board.role}</div>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div style={{ color: "#64748b" }}>Create or select a workspace to view boards.</div>
          )}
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
    <div style={{ maxWidth: 380, margin: "80px auto", padding: 24, fontFamily: "sans-serif", border: "1px solid #e2e8f0", borderRadius: 8 }}>
      <h2>Join Shared Board</h2>
      <form onSubmit={accept} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {!existingToken && (
          <input
            type="text"
            placeholder="Your display name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            style={{ padding: 8 }}
          />
        )}
        {error && <div style={{ color: "#dc2626" }}>{error}</div>}
        <button type="submit" style={{ padding: 10, background: "#2563eb", color: "#fff", border: 0, borderRadius: 6 }}>
          Join Board
        </button>
      </form>
    </div>
  );
}

function BoardScreen(props: { boardId: string; onBack: () => void }) {
  const token = useMemo(() => intakeBoardTokenFromUrl(), [props.boardId]);
  const [boardInfo, setBoardInfo] = useState<{ name: string; role: string } | null>(null);
  const [tool, setTool] = useState<CanvasTool>("select");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("Offline");
  const [peersCount, setPeersCount] = useState(0);
  const [recovery, setRecovery] = useState<RecoveryPayload | null>(null);
  const [rightPanel, setRightPanel] = useState<"none" | "comments" | "versions" | "ai">("none");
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
          setBoardInfo({ name: "Board", role: "editor" });
        }
      });

    const boardClient = createBoardClient({
      boardId: props.boardId,
      wsUrl: getWsUrl(),
      token,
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

    return () => {
      cancelled = true;
      unsub();
      window.dispatchEvent(new CustomEvent("mirro:board-mounted", { detail: null }));
      boardClient.destroy();
      setClient(null);
    };
  }, [props.boardId, token]);

  if (!token) {
    return (
      <div style={{ padding: 32, fontFamily: "sans-serif" }}>
        Missing authentication token for board. <button onClick={props.onBack}>Go home</button>
      </div>
    );
  }

  const readOnly = boardInfo?.role === "viewer" || boardInfo?.role === "commenter";
  const tools: Array<{ id: CanvasTool; label: string }> = [
    { id: "select", label: "Select" },
    { id: "hand", label: "Hand" },
    { id: "sticky", label: "Sticky" },
    { id: "rect", label: "Rect" },
    { id: "ellipse", label: "Ellipse" },
    { id: "text", label: "Text" },
    { id: "connector", label: "Arrow" },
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

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh", fontFamily: "sans-serif" }}>
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 16px", borderBottom: "1px solid #e2e8f0", background: "#ffffff" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <button type="button" onClick={props.onBack}>Back</button>
          <strong>{boardInfo?.name ?? "Loading..."}</strong>
          <span style={{ fontSize: 12, padding: "2px 6px", background: "#f1f5f9", borderRadius: 4 }}>
            {boardInfo?.role ?? "..."}
          </span>
          <span data-testid="save-status" style={{ fontSize: 12, color: saveStatus === "Saved" ? "#16a34a" : saveStatus === "Saving" ? "#d97706" : "#64748b" }}>
            {saveStatus}
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span data-testid="presence-peer" style={{ fontSize: 12 }}>Peers: {peersCount}</span>
          {!readOnly && (
            <>
              <button type="button" onClick={() => applyBoardTemplate(client, "retro")}>Retro</button>
              <button type="button" onClick={() => applyBoardTemplate(client, "user_journey")}>Journey</button>
            </>
          )}
          <button type="button" onClick={() => exportBoardSvg(client, props.boardId)}>Export SVG</button>
          <button type="button" onClick={() => setRightPanel((p) => (p === "comments" ? "none" : "comments"))}>Comments</button>
          <button type="button" onClick={() => setRightPanel((p) => (p === "versions" ? "none" : "versions"))}>Versions</button>
          <button type="button" onClick={() => setRightPanel((p) => (p === "ai" ? "none" : "ai"))}>AI</button>
        </div>
      </header>

      {recovery && (
        <div style={{ padding: "8px 16px", background: "#fef2f2", color: "#991b1b", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span>
            Session reset ({recovery.reason}). {recovery.unsavedCount} unsaved change(s) captured.
          </span>
          <button type="button" onClick={downloadRecovery}>Download recovery JSON</button>
        </div>
      )}

      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        <aside style={{ width: 84, padding: 8, borderRight: "1px solid #e2e8f0", background: "#ffffff", display: "flex", flexDirection: "column", gap: 6 }}>
          {tools.map((t) => {
            const disabled = readOnly && t.id !== "select" && t.id !== "hand";
            return (
              <button
                key={t.id}
                type="button"
                data-testid={`tool-${t.id}`}
                disabled={disabled}
                onClick={() => setTool(t.id)}
                style={{
                  padding: "6px 4px",
                  fontSize: 12,
                  background: tool === t.id ? "#dbeafe" : "#f8fafc",
                  border: "1px solid #cbd5e1",
                  borderRadius: 4,
                  cursor: disabled ? "not-allowed" : "pointer",
                  opacity: disabled ? 0.5 : 1,
                }}
              >
                {t.label}
              </button>
            );
          })}
        </aside>
        <main style={{ flex: 1, position: "relative" }}>
          {client && (
            <KonvaBoard
              client={client}
              tool={tool}
              onToolChange={setTool}
              readOnly={readOnly}
              selectedIds={selectedIds}
              onSelectionChange={setSelectedIds}
            />
          )}
        </main>
        {rightPanel !== "none" && (
          <aside style={{ width: 300, borderLeft: "1px solid #e2e8f0", background: "#ffffff", padding: 12, overflowY: "auto" }}>
            <h3 style={{ marginTop: 0, textTransform: "capitalize" }}>{rightPanel}</h3>
            {rightPanel === "comments" && (
              <CommentsPanel boardId={props.boardId} readOnly={readOnly} selectedIds={selectedIds} />
            )}
            {rightPanel === "versions" && (
              <VersionsPanel boardId={props.boardId} readOnly={readOnly} />
            )}
            {rightPanel === "ai" && (
              <AiPanel boardId={props.boardId} client={client} readOnly={readOnly} selectedIds={selectedIds} />
            )}
          </aside>
        )}
      </div>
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
    return <BoardScreen boardId={boardId} onBack={() => navigate("/", setPath)} />;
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
    return <div style={{ padding: 32, fontFamily: "sans-serif" }}>Loading...</div>;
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
