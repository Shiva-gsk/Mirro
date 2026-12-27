# Mirro — System Architecture

Mirro is designed around a **single canonical source of truth per board**: a **Yjs CRDT document** backed by an append-only **PostgreSQL update log and compacted snapshots**. Every edit—whether from a browser WebSocket, a REST API call, a version restore, or an AI facilitator job—flows into that same CRDT document.

---

## 1. High-Level Topology

![Mirro System Architecture](docs/assets/architecture-topology.png)

### Why this topology?
- **Vercel** serves the static SPA fast from the edge and rewrites `/api/*` to the backend so REST calls are same-origin (no CORS preflights, single base URL for automated graders).
- **Fly.io** runs a persistent Node.js container (`auto_stop_machines = "off"`, `min_machines_running = 1`) because serverless functions cannot hold long-lived Hocuspocus WebSocket connections or in-memory Yjs documents.
- **Neon PostgreSQL** provides durable storage for compacted snapshots, incremental updates, auth/permissions, comments, versions, and the `ai_jobs` queue.

---

## 2. Core Components

### 2.1 Web Client (`apps/web` + `packages/crdt-client`)
- **Imperative Konva Canvas (`KonvaBoard.tsx`)**: Uses two separate Konva layers (`objectsLayer` for sticky notes/shapes/frames/connectors and `overlayLayer` for selection handles and remote peer cursors) plus viewport culling so remote cursor movement never triggers a full-board redraw.
- **Local CRDT & Offline (`createBoardClient`)**:
  - Persists the local `Y.Doc` to browser **IndexedDB** (`y-indexeddb`) so offline edits survive reloads and merge automatically on reconnect.
  - Wraps the WebSocket with `CountingWebSocket` to count outgoing Sync Step2 and Update wire frames so the client's `"Saved"` indicator matches the server's commit acknowledgements.
  - Scopes `Y.UndoManager` strictly to `objects` (`localOrigin`), keeping `boardMeta` (such as `aiJob:*` markers) outside the undo stack.

### 2.2 Realtime Sync & Validation (`services/backend/src/realtime`)
Every editor WebSocket update passes through a four-stage pipeline before peers or the database accept it:

1. **Stage 0 (Auth & Gate)**: `onAuthenticate` hashes the bearer token (`SHA-256`), checks `board_members`, and marks `viewer`/`commenter` connections `readOnly = true`.
2. **Stage 1 (Wire & Byte Limits)**: `beforeHandleMessage` parses the Hocuspocus envelope, rejects client-sent stateless messages, enforces byte/struct/delete-range limits, and blocks disallowed Yjs types (`Y.Text`, `Y.Array`, `Y.Xml*`).
3. **Stage 2 (Shadow Document Validation)**: Every active board maintains a **shadow `Y.Doc`**. Editor updates are applied to the shadow doc first and checked against `strictBoardObjectSchema` (valid IDs, immutable `type`/`createdAt`, write-once `aiJob:*` markers).
   - Missing dependencies → explicit close `4409 resync` (client keeps doc and resyncs).
   - Invalid update → rebuild shadow, record strike, explicit close `4400 rejected:<reason>` (client saves a recovery JSON copy and starts a fresh `Y.Doc`).
4. **Stage 3 (Normalization & Persistence)**: Accepted updates run deterministic `repairDocument` (breaking parent cycles, clearing dangling refs), then enter the per-board FIFO `BoardPersistQueue`. `commitBatch()` locks the board row (`SELECT last_sequence ... FOR UPDATE`) before deduping `update_id`s, allocates gap-free `BigInt` sequences, commits to `board_updates`, and sends `{ type: "saved", n }` back to the originating socket.

### 2.3 MutationGateway (`services/backend/src/gateway/mutation-gateway.ts`)
REST mutations (`POST/PATCH/DELETE /api/boards/:id/objects`), version restores, and AI fallback applies use **commit-then-publish** ordering:
1. Clone the live `Y.Doc` (or load from PostgreSQL) into a temporary replica.
2. Apply the command and capture the resulting Yjs update bytes.
3. Commit the update via `BoardPersistQueue.enqueueAndWait()`.
4. Only after PostgreSQL `COMMIT`, apply the update to the live `Y.Doc` via `openDirectConnection` (`skipPersist: true`) so all connected browsers see it live.

### 2.4 Async AI Facilitator (`services/backend/src/ai`)
- **Worker Isolation**: `src/ai/worker/` is forbidden by ESLint from importing `gateway` or `realtime`. It polls `ai_jobs` using `FOR UPDATE SKIP LOCKED`, enforces `AI_JOB_TIMEOUT_MS`, calls OpenRouter (`openrouter/free` + fallback models), and writes Zod-validated proposals to `ai_jobs`.
- **Client-First Apply + Server Fallback**:
  1. The requesting browser polls `GET /api/ai/jobs/:id`, claims a 10-second lease (`POST .../claim`), applies the proposal + `aiJob:<id>` marker in one undoable transaction, and confirms `POST .../applied`.
  2. If the browser disconnects before applying, `sweepPendingAiJobs()` applies the proposal server-side through `MutationGateway` once the lease expires.
  3. `POST .../revert` runs a compensating transaction that tombstones AI-created objects and restores only fields the user hasn't subsequently edited.

---

## 3. Data Model (`infra/migrations/001_initial.sql`)

| Domain | Tables | Purpose |
|---|---|---|
| **Identity & Auth** | `users`, `auth_tokens` | Email/password or guest users; SHA-256 hashed opaque `session` and `eval` bearer tokens. |
| **Access & Sharing** | `workspaces`, `workspace_members`, `boards`, `board_members`, `board_share_links` | Workspace/board ownership, server-enforced roles (`owner`, `editor`, `commenter`, `viewer`), and revocable share links. |
| **CRDT Persistence** | `board_snapshots`, `board_updates` | Gzip-compressed Yjs state snapshots (`covered_sequence`) + gap-free `BigInt` incremental update log (`update_id` dedupe). Auto-compaction (`compactBoard`) runs every `COMPACT_EVERY_UPDATES` updates, verifies the compressed snapshot, and prunes old tail rows. |
| **Version History** | `board_versions` | `checkpoint`, `manual`, and `restore_backup` full-state snapshots. Restoring saves a `restore_backup` first, then applies a compensating transaction through `MutationGateway`. |
| **Collaboration** | `comments`, `comment_mentions`, `notifications`, `audit_log` | Object-linked comment threads, `@mention` records, deduplicated unread notifications, and security/revert audit events. |
| **Async AI** | `ai_jobs` | Postgres-backed job queue (`kind` in `cluster`, `diagram`, `summary`, `critique`), `apply_state` lease/fencing (`claim_token`, `claim_expires_at`), and `proposal` JSONB. |
| **Isolation** | `mirro_ai` (DB Role) | Least-privilege PostgreSQL role with read access to board state/members and read/update access on `ai_jobs` only. |

---

## 4. Key Architectural Tradeoffs

| Area | Decision | Tradeoff |
|---|---|---|
| **Canvas Rendering** | Imperative Konva (`konva`) instead of `react-konva` | Lower JS heap usage (~1.5x less at 2,000 objects) and direct layer/culling control, at the cost of manual imperative node management. |
| **Update Validation** | Per-board shadow `Y.Doc` before live apply | Prevents malformed or unauthorized updates from reaching peers while keeping full CRDT offline merge; doubles in-memory server doc footprint per active board. |
| **Save Acknowledgements** | Wire-level `CountingWebSocket` + post-commit `sendStateless` | Correctly counts delete-only updates and guarantees `"Saved"` means PostgreSQL-committed (unlike state vectors or Hocuspocus `SyncStatus`). |
| **Single Backend Process** | `PROCESS_ROLE=all` on one always-on VM | Zero-hop `MutationGateway` and no Redis/BullMQ ops overhead; trades horizontal multi-instance scaling (which remains an additive Redis extension). |
| **AI Job Queue** | PostgreSQL `ai_jobs` table (`FOR UPDATE SKIP LOCKED`) | Transactional consistency with board permissions and no extra queue broker; introduces ~500 ms worker polling latency. |
| **Evaluation Hooks** | Build-time (`VITE_EVAL_MODE`) + runtime (`/api/config`) gate | Automated graders can inspect canvas state via `window.__mirro` and DOM mirror, while normal production builds tree-shake all eval code out (verified by CI). |
