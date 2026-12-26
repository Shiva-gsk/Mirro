import { useEffect, useState } from "react";
import { BOARD_TEMPLATES, objectsToSvg } from "@mirro/board-schema";
import type { BoardClient } from "@mirro/crdt-client";
import type { AiProposal } from "@mirro/contracts";
import { apiFetch } from "../api.js";

interface CommentRow {
  id: string;
  object_id: string | null;
  author_name?: string;
  body: string;
  resolved_at: string | null;
  created_at: string;
}

interface BoardMemberRow {
  user_id: string;
  display_name: string;
  email: string | null;
  role: string;
}

interface ShareLinkRow {
  id: string;
  role: string;
  expires_at: string | null;
  revoked_at: string | null;
}

interface VersionRow {
  id: string;
  label: string | null;
  kind: string;
  created_at: string;
}

interface AiJobStatusRow {
  job_id: string;
  kind: string;
  status: string;
  progress: number;
  stage: string | null;
  apply_state: string;
  proposal?: AiProposal;
  error?: { code: string; message: string };
}

export function CommentsPanel(props: { boardId: string; readOnly: boolean; selectedIds: string[] }) {
  const [comments, setComments] = useState<CommentRow[]>([]);
  const [members, setMembers] = useState<BoardMemberRow[]>([]);
  const [mentionIds, setMentionIds] = useState<string[]>([]);
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const [cRes, mRes] = await Promise.all([
        apiFetch<{ comments: CommentRow[] }>(`/api/boards/${props.boardId}/comments`),
        apiFetch<{ members: BoardMemberRow[] }>(`/api/boards/${props.boardId}/members`).catch(() => ({
          members: [],
        })),
      ]);
      setComments(cRes.comments);
      setMembers(mRes.members);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load comments");
    }
  };

  useEffect(() => {
    void load();
  }, [props.boardId]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!body.trim()) return;
    try {
      await apiFetch(`/api/boards/${props.boardId}/comments`, {
        method: "POST",
        body: JSON.stringify({
          body: body.trim(),
          ...(props.selectedIds[0] ? { object_id: props.selectedIds[0] } : {}),
          mentioned_user_ids: mentionIds,
        }),
      });
      setBody("");
      setMentionIds([]);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to post comment");
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <textarea
          className="mirro-textarea"
          rows={2}
          placeholder={props.selectedIds[0] ? "Comment on selected item..." : "Add a comment..."}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        {members.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
            <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>Mention:</span>
            {members.map((m) => {
              const active = mentionIds.includes(m.user_id);
              return (
                <button
                  key={m.user_id}
                  type="button"
                  onClick={() =>
                    setMentionIds((prev) =>
                      active ? prev.filter((id) => id !== m.user_id) : [...prev, m.user_id],
                    )
                  }
                  className={`mirro-btn ${active ? "mirro-btn-active" : ""}`}
                  style={{ height: 22, fontSize: 11, padding: "0 6px" }}
                >
                  @{m.display_name}
                </button>
              );
            })}
          </div>
        )}
        <button type="submit" className="mirro-btn mirro-btn-primary">
          Post comment
        </button>
      </form>
      {error && <div style={{ color: "#d93025", fontSize: 12 }}>{error}</div>}
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {comments.length === 0 && (
          <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>No comments yet.</div>
        )}
        {comments.map((c) => (
          <div key={c.id} className="mirro-card" style={{ opacity: c.resolved_at ? 0.6 : 1 }}>
            <div style={{ fontSize: 12, fontWeight: 600 }}>{c.author_name ?? "User"}</div>
            <div style={{ fontSize: 13, margin: "4px 0 8px", lineHeight: 1.4 }}>{c.body}</div>
            {!props.readOnly && (
              <button
                type="button"
                className="mirro-btn"
                style={{ height: 26, fontSize: 11, padding: "0 8px" }}
                onClick={() => {
                  const action = c.resolved_at ? "reopen" : "resolve";
                  void apiFetch(`/api/boards/${props.boardId}/comments/${c.id}/${action}`, { method: "POST" }).then(load);
                }}
              >
                {c.resolved_at ? "Reopen" : "Resolve"}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function VersionsPanel(props: { boardId: string; readOnly: boolean }) {
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [label, setLabel] = useState("");
  const [previewInfo, setPreviewInfo] = useState<Record<string, number>>({});

  const load = async () => {
    const res = await apiFetch<{ versions: VersionRow[] }>(`/api/boards/${props.boardId}/versions`);
    setVersions(res.versions);
  };

  useEffect(() => {
    void load();
  }, [props.boardId]);

  const saveVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return;
    await apiFetch(`/api/boards/${props.boardId}/versions`, {
      method: "POST",
      body: JSON.stringify({ label: label.trim() }),
    });
    setLabel("");
    await load();
  };

  const previewVersion = async (versionId: string) => {
    const res = await apiFetch<{ objects: unknown[] }>(
      `/api/boards/${props.boardId}/versions/${versionId}/objects`,
    );
    setPreviewInfo((prev) => ({ ...prev, [versionId]: res.objects.length }));
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {!props.readOnly && (
        <form onSubmit={saveVersion} style={{ display: "flex", gap: 6 }}>
          <input
            className="mirro-input"
            type="text"
            placeholder="Version name..."
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          <button type="submit" className="mirro-btn mirro-btn-primary">
            Save
          </button>
        </form>
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {versions.length === 0 && (
          <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>No saved versions yet.</div>
        )}
        {versions.map((v) => (
          <div key={v.id} className="mirro-card">
            <div style={{ fontSize: 13, fontWeight: 600 }}>{v.label ?? v.kind}</div>
            <div style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 2 }}>
              {v.kind} · {new Date(v.created_at).toLocaleString()}
            </div>
            {previewInfo[v.id] !== undefined && (
              <div style={{ fontSize: 11, color: "#1a73e8", marginTop: 4 }}>
                Preview: {previewInfo[v.id]} object(s)
              </div>
            )}
            <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
              <button
                type="button"
                className="mirro-btn"
                style={{ height: 26, fontSize: 11, padding: "0 8px" }}
                onClick={() => void previewVersion(v.id)}
              >
                Preview
              </button>
              {!props.readOnly && (
                <button
                  type="button"
                  className="mirro-btn"
                  style={{ height: 26, fontSize: 11, padding: "0 8px" }}
                  onClick={() => {
                    void apiFetch(`/api/boards/${props.boardId}/versions/${v.id}/restore`, {
                      method: "POST",
                      body: JSON.stringify({ confirm: true }),
                    }).then(load);
                  }}
                >
                  Restore
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function SharePanel(props: { boardId: string; isOwner: boolean }) {
  const [role, setRole] = useState<"editor" | "commenter" | "viewer">("editor");
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [links, setLinks] = useState<ShareLinkRow[]>([]);
  const [members, setMembers] = useState<BoardMemberRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const mRes = await apiFetch<{ members: BoardMemberRow[] }>(`/api/boards/${props.boardId}/members`);
      setMembers(mRes.members);
      if (props.isOwner) {
        const lRes = await apiFetch<{ share_links: ShareLinkRow[] }>(
          `/api/boards/${props.boardId}/share-links`,
        );
        setLinks(lRes.share_links);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load sharing info");
    }
  };

  useEffect(() => {
    void load();
  }, [props.boardId, props.isOwner]);

  const createLink = async () => {
    setError(null);
    try {
      const res = await apiFetch<{ url: string }>(`/api/boards/${props.boardId}/share-links`, {
        method: "POST",
        body: JSON.stringify({ role }),
      });
      setCreatedUrl(`${window.location.origin}${res.url}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create share link");
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {props.isOwner && (
        <div className="mirro-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 600 }}>Create share link</div>
          <div style={{ display: "flex", gap: 6 }}>
            <select
              className="mirro-input"
              value={role}
              onChange={(e) => setRole(e.target.value as "editor" | "commenter" | "viewer")}
            >
              <option value="editor">Editor</option>
              <option value="commenter">Commenter</option>
              <option value="viewer">Viewer</option>
            </select>
            <button type="button" className="mirro-btn mirro-btn-primary" onClick={() => void createLink()}>
              Create
            </button>
          </div>
          {createdUrl && (
            <div style={{ fontSize: 12, wordBreak: "break-all", background: "#f1f3f4", padding: 6, borderRadius: 6 }}>
              {createdUrl}
            </div>
          )}
        </div>
      )}

      {error && <div style={{ color: "#d93025", fontSize: 12 }}>{error}</div>}

      <div>
        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Board Members</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {members.map((m) => (
            <div key={m.user_id} className="mirro-card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: 8 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>{m.display_name}</div>
                <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>{m.role}</div>
              </div>
              {props.isOwner && m.role !== "owner" && (
                <select
                  className="mirro-input"
                  style={{ width: "auto", padding: "4px 6px", fontSize: 12 }}
                  value={m.role}
                  onChange={(e) => {
                    void apiFetch(`/api/boards/${props.boardId}/members/${m.user_id}`, {
                      method: "PUT",
                      body: JSON.stringify({ role: e.target.value }),
                    }).then(load);
                  }}
                >
                  <option value="editor">editor</option>
                  <option value="commenter">commenter</option>
                  <option value="viewer">viewer</option>
                </select>
              )}
            </div>
          ))}
        </div>
      </div>

      {props.isOwner && links.length > 0 && (
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Active Share Links</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {links
              .filter((l) => !l.revoked_at)
              .map((l) => (
                <div key={l.id} className="mirro-card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: 8 }}>
                  <span style={{ fontSize: 12 }}>{l.role}</span>
                  <button
                    type="button"
                    className="mirro-btn"
                    style={{ height: 24, fontSize: 11, padding: "0 8px" }}
                    onClick={() => {
                      void apiFetch(`/api/boards/${props.boardId}/share-links/${l.id}`, {
                        method: "DELETE",
                      }).then(load);
                    }}
                  >
                    Revoke
                  </button>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function AiPanel(props: {
  boardId: string;
  client: BoardClient | null;
  readOnly: boolean;
  selectedIds: string[];
}) {
  const [assistPrompt, setAssistPrompt] = useState("");
  const [diagramPrompt, setDiagramPrompt] = useState("");
  const [job, setJob] = useState<AiJobStatusRow | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pollJob = async (jobId: string) => {
    for (let i = 0; i < 60; i += 1) {
      const status = await apiFetch<AiJobStatusRow>(`/api/ai/jobs/${jobId}`);
      setJob(status);
      if (status.status === "succeeded" && status.apply_state === "pending" && props.client) {
        try {
          const claim = await apiFetch<{ proposal: AiProposal; claim_token: string }>(
            `/api/ai/jobs/${jobId}/claim`,
            { method: "POST" },
          );
          const doc = props.client.getDoc();
          doc.transact(() => {
            const objectsMap = doc.getMap("objects");
            const meta = doc.getMap("boardMeta");
            meta.set(`aiJob:${jobId}`, { via: "client" });
            for (const p of claim.proposal.patches) {
              if (p.set.deleted === true) {
                props.client!.deleteObject(p.id);
              } else {
                const patchFields = { ...p.set };
                delete patchFields.deleted;
                if (Object.keys(patchFields).length > 0) {
                  props.client!.patchObject(p.id, patchFields);
                }
              }
            }
            for (const item of claim.proposal.creates) {
              if (!objectsMap.has(item.id)) {
                props.client!.createObject({ ...item, z: item.z ?? 1, createdAt: Date.now() });
              }
            }
          }, props.client.localOrigin);
          await apiFetch(`/api/ai/jobs/${jobId}/applied`, {
            method: "POST",
            body: JSON.stringify({ claim_token: claim.claim_token }),
          });
          setJob((prev) => (prev ? { ...prev, apply_state: "applied" } : prev));
        } catch {
          // Fallback sweeper handles unclaimed jobs
        }
        return;
      }
      if (status.status === "failed" || status.status === "cancelled" || status.apply_state === "applied") {
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  };

  const runJob = async (path: string, body: unknown) => {
    setError(null);
    try {
      const res = await apiFetch<{ job_id: string }>(`/api/boards/${props.boardId}/ai/${path}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      await pollJob(res.job_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI request failed");
    }
  };

  const runAssist = (instruction: string) =>
    runJob("assist", {
      instruction,
      ...(props.selectedIds.length > 0 ? { selected_ids: props.selectedIds } : {}),
    });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: 0, lineHeight: 1.4 }}>
        Board text is sent to the configured AI model provider.
      </p>

      <div className="mirro-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 12, fontWeight: 600 }}>Ask AI to edit or critique</div>
        <textarea
          className="mirro-textarea"
          rows={2}
          placeholder="e.g. Replace Redis with Memcached, delete old frame, or tidy layout..."
          value={assistPrompt}
          onChange={(e) => setAssistPrompt(e.target.value)}
        />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          <button
            type="button"
            className="mirro-btn"
            style={{ height: 24, fontSize: 11, padding: "0 8px" }}
            disabled={props.readOnly}
            onClick={() => void runAssist("Tidy and align all objects neatly without overlapping")}
          >
            Tidy layout
          </button>
          <button
            type="button"
            className="mirro-btn"
            style={{ height: 24, fontSize: 11, padding: "0 8px" }}
            disabled={props.readOnly}
            onClick={() => void runAssist("Critique this board and add 2-3 sticky notes with improvements")}
          >
            Critique
          </button>
          {props.selectedIds.length > 0 && (
            <button
              type="button"
              className="mirro-btn"
              style={{ height: 24, fontSize: 11, padding: "0 8px" }}
              disabled={props.readOnly}
              onClick={() => void runAssist("Delete the selected objects and clean up any dangling connectors")}
            >
              Delete selected
            </button>
          )}
        </div>
        <button
          type="button"
          className="mirro-btn mirro-btn-primary"
          disabled={props.readOnly || !assistPrompt.trim()}
          onClick={() => {
            const text = assistPrompt.trim();
            setAssistPrompt("");
            void runAssist(text);
          }}
        >
          Run AI Assistant
        </button>
      </div>

      <div style={{ display: "flex", gap: 6 }}>
        <input
          className="mirro-input"
          type="text"
          placeholder="New diagram from prompt..."
          value={diagramPrompt}
          onChange={(e) => setDiagramPrompt(e.target.value)}
        />
        <button
          type="button"
          className="mirro-btn mirro-btn-primary"
          data-testid="ai-diagram"
          disabled={props.readOnly || !diagramPrompt.trim()}
          onClick={() => void runJob("diagram", { prompt: diagramPrompt.trim() })}
        >
          Diagram
        </button>
      </div>

      <button
        type="button"
        className="mirro-btn"
        data-testid="ai-cluster"
        disabled={props.readOnly || props.selectedIds.length < 2}
        onClick={() => void runJob("cluster", { object_ids: props.selectedIds })}
      >
        Cluster selected ({props.selectedIds.length})
      </button>

      <button
        type="button"
        className="mirro-btn"
        data-testid="ai-summary"
        disabled={props.readOnly}
        onClick={() => void runJob("summary", { scope: "board" })}
      >
        Summarize board
      </button>

      {job && (
        <div data-testid="ai-progress" className="mirro-card" style={{ fontSize: 12 }}>
          <div style={{ fontWeight: 600 }}>Status: {job.status} ({job.progress}%)</div>
          <div style={{ color: "var(--text-secondary)", marginTop: 2 }}>Apply: {job.apply_state}</div>
          {job.error && <div style={{ color: "#d93025", marginTop: 4 }}>{job.error.message}</div>}
          {job.apply_state === "applied" && (
            <button
              type="button"
              className="mirro-btn"
              style={{ height: 26, fontSize: 11, marginTop: 8 }}
              onClick={() => void apiFetch(`/api/ai/jobs/${job.job_id}/revert`, { method: "POST" })}
            >
              Undo AI result
            </button>
          )}
        </div>
      )}
      {error && <div style={{ color: "#d93025", fontSize: 12 }}>{error}</div>}
    </div>
  );
}

export function exportBoardSvg(client: BoardClient | null, boardId: string): void {
  if (!client) return;
  const svg = objectsToSvg(client.getObjects());
  const blob = new Blob([svg], { type: "image/svg+xml" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `mirro-${boardId}.svg`;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportBoardPng(client: BoardClient | null, boardId: string): void {
  if (!client) return;
  const svg = objectsToSvg(client.getObjects());
  const svgBlob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);
  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = img.width || 800;
    canvas.height = img.height || 600;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      canvas.toBlob((pngBlob) => {
        if (pngBlob) {
          const pngUrl = URL.createObjectURL(pngBlob);
          const a = document.createElement("a");
          a.href = pngUrl;
          a.download = `mirro-${boardId}.png`;
          a.click();
          URL.revokeObjectURL(pngUrl);
        }
      }, "image/png");
    }
    URL.revokeObjectURL(url);
  };
  img.src = url;
}

export function exportBoardPdf(client: BoardClient | null): void {
  if (!client) return;
  const svg = objectsToSvg(client.getObjects());
  const win = window.open("", "_blank");
  if (!win) return;
  win.document.write(
    `<!doctype html><html><head><title>Mirro Export</title><style>body{margin:0;display:grid;place-items:center;min-height:100vh;}svg{max-width:100%;height:auto;}</style></head><body>${svg}</body></html>`,
  );
  win.document.close();
  win.focus();
  win.print();
}

export function applyBoardTemplate(
  client: BoardClient | null,
  templateId: "retro" | "user_journey",
): void {
  if (!client) return;
  const spec = BOARD_TEMPLATES[templateId];
  const maxZ = client.getObjects().reduce((acc, o) => Math.max(acc, o.z), 0);
  const keyToId = new Map<string, string>();
  for (const item of spec.objects) {
    keyToId.set(item.key, `obj_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`);
  }
  client.getDoc().transact(() => {
    spec.objects.forEach((item, idx) => {
      const id = keyToId.get(item.key)!;
      const parentId = item.parentKey ? keyToId.get(item.parentKey) : undefined;
      client.createObject({
        id,
        type: item.type,
        x: item.x,
        y: item.y,
        w: item.w,
        h: item.h,
        z: maxZ + idx + 1,
        text: item.text,
        ...(parentId ? { parentId } : {}),
      });
    });
  }, client.localOrigin);
}
