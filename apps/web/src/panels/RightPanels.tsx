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
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await apiFetch<{ comments: CommentRow[] }>(`/api/boards/${props.boardId}/comments`);
      setComments(res.comments);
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
          mentioned_user_ids: [],
        }),
      });
      setBody("");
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
            {!props.readOnly && (
              <button
                type="button"
                className="mirro-btn"
                style={{ height: 26, fontSize: 11, padding: "0 8px", marginTop: 8 }}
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
        ))}
      </div>
    </div>
  );
}

export function AiPanel(props: {
  boardId: string;
  client: BoardClient | null;
  readOnly: boolean;
  selectedIds: string[];
}) {
  const [prompt, setPrompt] = useState("");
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
            for (const item of claim.proposal.creates) {
              if (!objectsMap.has(item.id)) {
                props.client!.createObject({ ...item, z: item.z ?? 1, createdAt: Date.now() });
              }
            }
            for (const p of claim.proposal.patches) {
              props.client!.patchObject(p.id, p.set);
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

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: 0, lineHeight: 1.4 }}>
        Board text is sent to the configured AI model provider.
      </p>
      <button
        type="button"
        className="mirro-btn"
        data-testid="ai-cluster"
        disabled={props.readOnly || props.selectedIds.length < 2}
        onClick={() => void runJob("cluster", { object_ids: props.selectedIds })}
      >
        Cluster selected ({props.selectedIds.length})
      </button>
      <div style={{ display: "flex", gap: 6 }}>
        <input
          className="mirro-input"
          type="text"
          placeholder="Generate diagram from prompt..."
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <button
          type="button"
          className="mirro-btn mirro-btn-primary"
          data-testid="ai-diagram"
          disabled={props.readOnly || !prompt.trim()}
          onClick={() => void runJob("diagram", { prompt: prompt.trim() })}
        >
          Go
        </button>
      </div>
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
