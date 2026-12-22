# Mirro — System Architecture (v4)

Decisions: `docs/decisions/ADR-0001` … `ADR-0005`. This document must not contradict them.

## 1. Goals and non-goals

### Goals
- Multi-user collaborative infinite canvas.
- Convergent edits under concurrency and offline/reconnect.
- Server-enforced workspace and board permissions.
- Durable board state, snapshots, restorable history.
- Async AI features whose results become normal, undoable board edits.
- Support 10+ concurrent editors; acceptance test uses six browsers.

### Bonus goals (additive, never at the expense of the core)
- Two realtime instances with Redis pub/sub.
- Voice to sticky notes; AI "critique my system design" comments.

### Non-goals
- Multi-region, plugins, executable board content, Figma-level vector editing.
- Character-level CRDT text inside every shape (`text` is last-writer-wins).
- Semantic merge of simultaneous edits to the same scalar field.

## 2. Topology

```text
   Vercel                                   Always-on container host (Fly/Railway/VM)
 ┌────────────────┐   /api/* rewrite       ┌─────────────────────────────────────────┐
 │ React SPA      │ ─────────────────────► │ services/backend (one image, roles)      │
 │ Konva + Yjs    │                        │  src/api      Fastify REST               │
 │ IndexedDB      │ ── wss (direct) ─────► │  src/realtime Hocuspocus / Yjs docs      │
 └────────────────┘                        │  src/gateway  MutationGateway (in-proc)  │
                                           │  src/ai       job runner + LLM provider  │
                                           └───────────────┬─────────────────────────┘
                                                           │ SQL
                                                  ┌────────▼────────┐        ┌───────────────┐
                                                  │ PostgreSQL      │        │ LLM via       │
                                                  │ (Neon/Supabase) │        │ OpenRouter    │
                                                  └─────────────────┘        └───────────────┘
                                         (Redis only for the two-instance bonus)
```

## 3. Responsibilities

### Web client (`apps/web`)
- Auth and workspace/board UI, canvas rendering and input, local Yjs doc + IndexedDB, WebSocket sync, Awareness cursors, per-user undo/redo, comments, notifications, AI panel, version history, export, templates.
- Never decides authorization.
- Applies AI proposals as local undo-tracked transactions (ADR-0004).

### Backend `src/api`
- Auth (register/login/logout/me, guest via share link), workspaces, boards, members, share links, comments, notifications, versions, AI job endpoints, evaluation routes.
- Opaque bearer-token resolution (hashed in DB).

### Backend `src/realtime`
- WebSocket auth (token in Hocuspocus auth message), role resolution, read-only connections for viewer/commenter.
- Owns live `Y.Doc` per board, shadow-doc validation and merge normalization, write-behind persistence (D2), snapshot compaction, presence.

### Backend `src/gateway`
- `MutationGateway.apply(principal, boardId, command)`: the single in-process path for REST eval hooks, AI fallback apply, revert, and restore. Commit, then publish (D1).
- `MutationGateway.read(boardId)`: returns canonical objects from the live doc (after catching up from the DB log if needed).

### Backend `src/ai`
- Postgres-backed job queue, progress, LLM provider, proposal validation, layout. The worker part runs isolated (ADR-0003) and reads board state read-only from the database; it never writes the board. The fallback applier and sweepers run in the `api` role and apply through the gateway (ADR-0004).

### PostgreSQL
- Identity, workspaces, boards, memberships, share links, tokens, comments, notifications, AI jobs, update log, snapshots, versions, audit log.

## 4. Communication

| From | To | Protocol | Purpose |
|---|---|---|---|
| Browser | Backend | HTTPS via Vercel rewrite | REST |
| Browser | Backend | WSS direct | Yjs sync, Awareness |
| Browser | Backend | SSE direct (optional) | Notification push; polling is the baseline |
| API / AI / realtime modules | Gateway | In-process call | All non-WebSocket writes |
| Backend | PostgreSQL | SQL | State |
| Backend | LLM provider | HTTPS | AI jobs |

## 5. Board lifecycle
1. Client authenticates (session or eval token) and loads board metadata over REST.
2. Client opens WebSocket for document `board:<id>`, sending the bearer token in the auth message.
3. Server resolves role; viewer/commenter become read-only connections.
4. Server loads latest snapshot + tail updates; client merges with IndexedDB state.
5. Editor updates are validated on a shadow doc, applied and broadcast, normalized if a merge broke a cross-object rule, committed (<= 100 ms batching), then acknowledged as saved.
6. REST/AI/restore writes go through the gateway and are committed before anyone sees them.
7. On disconnect the client keeps local state and re-syncs on reconnect. Demoted or rejected clients follow ADR-0001 §6.

## 6. Consistency and durability
See ADR-0001 (D1–D5). Summary: gateway writes are committed before ack; WebSocket writes are acknowledged as "saved" only after flush; the client retains unsaved edits.

## 7. Two-instance bonus (do last)
Design constraints to respect from day one:
- No board truth only in memory; sequence allocation in the database.
- Compaction reads snapshot + log from the database.
- `GET /objects` catches up from the DB log (`sequence > local high-water mark`) before answering, so read-after-write holds across instances.
When built: Redis channel per board, update IDs for dedupe, origin instance tag, role-change invalidation channel. The Hocuspocus Redis extension may be used if it satisfies these; record the choice in ADR-0006.

## 8. Health
- `GET /healthz`: process alive.
- `GET /readyz`: database reachable and migrations applied.

## 9. Security boundaries
- Browser credentials: opaque tokens, hashed at rest, scoped (eval tokens to one board).
- Origin allowlist on WebSocket.
- AI output is untrusted and validated.
- No board content or tokens in logs.

## 10. ADR required before changing
CRDT schema/engine, realtime server, durability model, deletion/restore semantics, auth or share-link model, AI apply pipeline, deployment topology.
