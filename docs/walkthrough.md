# Mirro — Codebase Walkthrough, Key Decisions & Tradeoffs

This document walks through the implemented Mirro monorepo architecture, the main engineering decisions made, and the practical tradeoffs behind them.

---

## 1. Monorepo Layout

| Package / App | Responsibility | Key Entry Points |
|---|---|---|
| `packages/board-schema` | Canonical object Zod schemas, safe normalization/repair, SVG export, and templates | [index.ts](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/packages/board-schema/src/index.ts), [export.ts](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/packages/board-schema/src/export.ts) |
| `packages/contracts` | Frozen v1 API, gateway command, and AI proposal Zod contracts (`CONTRACT_VERSION = "1.0.0"`) | [index.ts](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/packages/contracts/src/index.ts), [ai.ts](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/packages/contracts/src/ai.ts) |
| `packages/crdt-client` | Browser `Y.Doc` + `HocuspocusProvider` + `IndexeddbPersistence`, `CountingWebSocket`, per-user `UndoManager` | [index.ts](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/packages/crdt-client/src/index.ts), [envelope.ts](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/packages/crdt-client/src/envelope.ts) |
| `services/backend` | Fastify REST API, Hocuspocus `/realtime` WebSocket server, `MutationGateway`, persistence queue, and AI worker | [index.ts](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/services/backend/src/index.ts), [app.ts](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/services/backend/src/app.ts) |
| `apps/web` | React + Vite frontend with imperative Konva canvas, Google Whiteboard UI, and gated eval hooks | [App.tsx](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/apps/web/src/App.tsx), [KonvaBoard.tsx](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/apps/web/src/canvas/KonvaBoard.tsx) |
| `tests/eval-harness` | Automated grader-facing API verification runner | [index.ts](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/tests/eval-harness/src/index.ts) |

---

## 2. Backend Walkthrough (`services/backend`)

### 2.1 Process & Startup (`src/index.ts`, `src/app.ts`, `src/config.ts`)
- `loadConfig()` validates all environment variables with Zod and enforces `DATABASE_URL_WORKER` when `PROCESS_ROLE` is `"worker"` or `"all"`.
- `buildApp()` configures Fastify with:
  - Strict Origin allowlist + CORS (`403 FORBIDDEN_ORIGIN` for disallowed origins).
  - Safe `X-Request-Id` echo/generation and pathname-only request logging (no query strings or tokens logged).
  - `/healthz` (liveness, no DB), `/readyz` (DB + migration checksum check), and `/api/config` (`{ eval_mode, ai_enabled }`).
  - Route registration for Auth, Eval, Workspaces/Share Links, Board Objects, Versions, Comments/Notifications, and AI.
- `startBackend()` attaches the Hocuspocus WebSocket server at `/realtime` (unless `PROCESS_ROLE=worker`) and starts the AI worker polling loop and fallback sweeper intervals.

### 2.2 Realtime Sync & Validation (`src/realtime/`)
1. **Wire Envelope & Auth (`envelope.ts`, `server.ts`)**
   - `onAuthenticate` hashes the bearer token (`SHA-256`) against `auth_tokens`, checks `board_members`, and sets `connectionConfig.readOnly = true` for `viewer` and `commenter`.
2. **Stage 1 & 2 Validation (`validation.ts`)**
   - `beforeHandleMessage` parses the Hocuspocus wire envelope (`parseEnvelope`, `extractSyncPayload`) and blocks disallowed message types (including client-sent stateless messages).
   - Read-only connections skip Stage 1/2 shadow checks because Hocuspocus drops their writes before `onChange`.
   - `validateUpdateStage1` checks byte limits (`YJS_UPDATE_LIMIT_BYTES` / `YJS_SYNC_STEP2_LIMIT_BYTES`), struct/delete-range counts, and `Y.decodeUpdate` content kinds (allowing only `ContentAny`, `ContentDeleted`, and `Y.Map` `ContentType`).
   - `validateUpdateOnShadow` applies the update to a per-board shadow `Y.Doc` first:
     - Missing dependencies (`pendingStructs` / `pendingDs`) trigger explicit `ws.close(4409, "resync")` + throw.
     - Invalid roots, bad object IDs, `strictBoardObjectSchema` failures, immutable `type`/`createdAt` changes, or `aiJob:*` marker mutations rebuild the shadow doc, record a user strike (3 strikes in 60s blocks reconnect), and trigger `ws.close(4400, "rejected:<reason>")` + throw.
3. **Stage 3 Normalization & Persistence (`persist-queue.ts`, `loader.ts`, `compaction.ts`)**
   - Accepted updates fire `onChange`, run `repairDocument` (breaking parent cycles, clearing dangling refs, enforcing `maxObjectsPerBoard`) as a deterministic repair transaction, and enqueue entries onto `BoardPersistQueue`.
   - `commitBatch()` locks the board row (`SELECT last_sequence FROM boards WHERE id = $1 FOR UPDATE`) **before** deduping `update_id`s, allocates gap-free `BigInt` sequences, inserts into `board_updates`, commits, and only then sends `{ type: "saved", n }` stateless acks to the originating connection.
   - `compactBoard()` runs automatically every `COMPACT_EVERY_UPDATES` updates: loads snapshot + tail, gzip-compresses and verifies the new state, inserts into `board_snapshots`, and prunes old snapshots/updates per `snapshotKeep` / `updateTailKeep`.

### 2.3 MutationGateway & REST Hooks (`src/gateway/mutation-gateway.ts`, `src/api/`)
- All REST object mutations (`POST`/`PATCH`/`DELETE /api/boards/:boardId/objects`), version restores, AI fallback applies, and AI reverts go through `MutationGateway`.
- **Commit-then-publish ordering:** The gateway clones the live doc (or loads from PostgreSQL) into a replica `Y.Doc`, executes the mutation, captures the Yjs update bytes, commits them via `BoardPersistQueue.enqueueAndWait()`, and only after PostgreSQL commit applies the update to the live doc via `openDirectConnection` (`skipPersist: true`) so browsers see the change live without double-persisting.
- `POST /api/eval/session` (enabled only when `EVAL_MODE=true`) provisions a workspace, board, four role-scoped users (`owner`, `editor`, `commenter`, `viewer`), and `eval` tokens.

### 2.4 AI Facilitator (`src/ai/`)
- **Worker isolation (`src/ai/worker/`):** ESLint (`no-restricted-imports` in [eslint.config.mjs](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/eslint.config.mjs)) forbids `ai/worker/**` from importing `gateway` or `realtime`. The worker polls `ai_jobs` with `FOR UPDATE SKIP LOCKED`, enforces `AI_JOB_TIMEOUT_MS` via `AbortController`, and writes validated proposals to `ai_jobs`.
- **OpenRouter free-model provider (`provider.ts`):** Uses `openrouter/free` + fallback models, automatically retries without `response_format` if a free model returns HTTP `400`, strips markdown fences/prose via `extractJson()`, and validates outputs against Zod schemas inside the retry loop.
- **Capabilities (`layout.ts`, `apply.ts`, `routes.ts`, `sweeper.ts`):**
  - `cluster`: groups selected stickies into labeled frames.
  - `diagram`: generates color-coded architecture diagrams (frames, nodes, connectors).
  - `summary`: creates a summary frame with themes and action items.
  - `assist` (`POST /api/boards/:id/ai/assist`, stored as `kind = 'critique'`): receives a compact snapshot of current board objects and can create, modify (text, style, position, size, connectors), or delete existing diagrams/objects.
- **Client-first apply with server fallback:** Clients poll `/api/ai/jobs/:id`, claim a 10s lease (`POST .../claim`), apply changes + `aiJob:<id>` marker in `boardMeta` in one undoable transaction, and report `POST .../applied`. If the client disconnects, `sweepPendingAiJobs()` applies the proposal server-side via `MutationGateway`. `POST .../revert` runs a compensating transaction that restores only untouched fields.

---

## 3. Frontend & CRDT Client Walkthrough (`packages/crdt-client`, `apps/web`)

- **`packages/crdt-client`:**
  - `createBoardClient()` wraps `HocuspocusProvider` with `CountingWebSocket` (counting outgoing Sync Step2 and Update wire frames because Hocuspocus's `outgoingMessage` event omits Sync Step2 bytes).
  - `Y.UndoManager` tracks only `doc.getMap("objects")` with `localOrigin`, keeping `boardMeta` (`aiJob:*` markers) outside the undo stack.
  - On `4400` (rejected) or `4001` (role demoted/removed), the client captures a `RecoveryPayload`, clears local IndexedDB, and initializes a fresh `Y.Doc` (required because Yjs drops subsequent updates from a rejected `clientID`).
- **`apps/web`:**
  - [App.tsx](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/apps/web/src/App.tsx) handles `/login`, `/register`, `/` (workspace/board dashboard), `/s/:token` (share-link accept), and `/b/:boardId` (token intake via `?token=` or `#token=`).
  - [KonvaBoard.tsx](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/apps/web/src/canvas/KonvaBoard.tsx) uses imperative Konva with two separate layers (`objectsLayer` and `overlayLayer`) and viewport culling so pan/zoom and peer cursor updates avoid unnecessary full-scene rebuilds.
  - [RightPanels.tsx](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/apps/web/src/panels/RightPanels.tsx) provides Share & Member Management, Comments (with `@mention` picker & 5s unread notification polling), Versions (save/preview/restore), AI Facilitator, Templates (`Retro`, `Journey`), and `SVG`/`PNG`/`PDF` export.
  - [evalHooks/index.ts](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/apps/web/src/evalHooks/index.ts) is tree-shaken out unless `VITE_EVAL_MODE=true` and activates at runtime only when `/api/config` reports `eval_mode: true`.

---

## 4. Key Architectural Decisions & Tradeoffs

| Decision | Choice Made | Alternative Considered | Tradeoff |
|---|---|---|---|
| **Canvas Renderer** | Imperative `konva` behind `KonvaBoard.tsx` | `react-konva` | Imperative Konva uses ~1.5x less JS heap at 2,000 objects (spike S2) and gives direct layer/culling control, at the cost of manual imperative node lifecycle code. |
| **Realtime Validation** | Per-board shadow `Y.Doc` in `beforeHandleMessage` | Command-only REST mutations or post-apply validation | Shadow doc catches malformed/unauthorized Yjs updates before peers see them while preserving full CRDT offline merge; doubles in-memory server doc footprint per active board. |
| **Save Acknowledgements** | `CountingWebSocket` wire wrapper + server `sendStateless({ type: "saved", n })` after DB commit | Yjs state vector or Hocuspocus `SyncStatus` | State vectors don't advance on deletes (F3) and `SyncStatus` fires before DB commit; wrapping `WebSocket.send` keeps client/server counters aligned across reconnects. |
| **Gateway Durability** | Commit-then-apply via replica `Y.Doc` + `BoardPersistQueue` | Apply-first then persist | Guarantees REST/restore/AI-fallback callers never receive `2xx` before PostgreSQL commit, at the cost of extra replica encode/apply overhead per gateway command. |
| **AI Worker Isolation** | Separate `ai/worker/` modules + `FOR UPDATE SKIP LOCKED` + ESLint import ban | In-request synchronous LLM calls | Keeps slow/untrusted LLM calls off the HTTP/WS event loop and enforces least-privilege DB access (`mirro_ai`), at the cost of polling latency (~500ms). |
| **AI Assist Schema** | Reused `ai_jobs.kind = 'critique'` + additive fields on `aiProposalPatchSchema` | New DB migration + breaking contract bump | Zero-migration deployment compatibility and full `Ctrl+Z` / server revert support for AI edits and deletes, while preserving frozen v1 contract exports. |
| **PDF Export** | Client-side SVG print window (`window.print()`) | Bundling `jsPDF` + `svg2pdf.js` | Keeps the web bundle small and avoids heavy PDF font/layout dependencies, relying on the browser's native Save-as-PDF print dialog. |
