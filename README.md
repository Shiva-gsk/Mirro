# Mirro

**Mirro** is a realtime collaborative whiteboard with offline CRDT merge and an async AI facilitator. Teams can brainstorm with sticky notes, draw system diagrams, organize with frames, comment with `@mentions`, restore version history, and export boards to SVG/PNG/PDF.

---

## Live Deployment & Test Logins

- **Live Web URL:** `https://mirro-seven-dusky.vercel.app` (works in incognito; `/api/*` rewrites to `https://mirro.fly.dev`)
- **Realtime WebSocket:** `wss://mirro.fly.dev/realtime`

### Option A — Register / Sign In via UI
1. Open `https://mirro-seven-dusky.vercel.app/register` in an incognito window.
2. Create any account (e.g. `demo@mirro.app` / password `>= 8` chars) → create a workspace → create a board.

### Option B — Evaluation Session (4 Role-Scoped Test Logins)
When `EVAL_MODE=true`, generate an isolated board with `owner`, `editor`, `commenter`, and `viewer` tokens:
```powershell
$session = Invoke-RestMethod -Method Post -Uri "https://mirro-seven-dusky.vercel.app/api/eval/session"
# Open in incognito:
# https://mirro-seven-dusky.vercel.app/b/$($session.board_id)?token=$($session.owner_token)
# https://mirro-seven-dusky.vercel.app/b/$($session.board_id)?token=$($session.editor_token)
# https://mirro-seven-dusky.vercel.app/b/$($session.board_id)?token=$($session.viewer_token)
```

---

## Feature Status

| Requirement | Status | Notes |
|---|---|---|
| **M1 Workspaces & Permissions** | Complete | Auth (`register`/`login`/`logout`/`me`), workspaces, boards, server-enforced `owner`/`editor`/`commenter`/`viewer` roles, share links (`/s/:token`). |
| **M2 Canvas** | Complete | Infinite pan/zoom (`5%–400%`), sticky, rect, ellipse, text, connector, frame (parenting & child move), inline edit, resize, copy/paste, per-user undo/redo. |
| **M3 Realtime Collaboration** | Complete | Yjs + Hocuspocus `/realtime`, Stage 1–3 shadow validation, live peer cursors/selections, IndexedDB offline merge, recovery download. |
| **M4 Persistence & History** | Complete | PostgreSQL snapshots + `board_updates` log, auto-compaction, version save/preview/restore with `restore_backup`. *(2,000-object <2s cold load unbenchmarked on final prod build.)* |
| **M5 Comments** | Complete | Board & object comments, resolve/reopen, `@mention` member picker, notifications + 5s bell polling. |
| **M6 AI Facilitator** | Complete | Async `ai_jobs` via OpenRouter (`openrouter/free`), `assist` (create/modify/delete/tidy/critique), `diagram`, `cluster`, `summary`, undoable via `Ctrl+Z` & `/revert`. |
| **G1 Export & Templates** | Complete | `SVG`, `PNG`, and `PDF` export; `Retro` and `User Journey` templates. |
| **G2 Smooth Pan @ 2,000 Objects** | Implemented | Dual Konva layers (`objectsLayer` + `overlayLayer`) and viewport culling; unbenchmarked at 2,000 objects on target hardware. |

---

## AI Usage Log

- **Development Assistance:** AI coding assistants (Antigravity / Gemini) were used to scaffold monorepo boilerplate, draft TypeScript/SQL modules from the engineering specs in `docs/`, diagnose schema mismatches, and generate unit tests. All code was verified with `pnpm lint`, `pnpm typecheck`, `pnpm test:build-integrity`, and Vitest suites.
- **Runtime AI Facilitator:** Uses OpenRouter (`AI_BASE_URL=https://openrouter.ai/api/v1`, `AI_MODEL=openrouter/free` with free model fallbacks) inside an isolated worker (`services/backend/src/ai/worker/`). Only board object summaries/prompts are sent to the configured provider; all outputs are Zod-validated before touching the board.

---

## Core Capabilities

- **Infinite Canvas (`apps/web`)**: Pan and zoom (`5%–400%`), sticky notes, rectangles, ellipses, text, connectors (snapping to anchors), frames (drag-to-parent, move children together), inline text editing, copy/paste, and per-user undo/redo (`Ctrl/Cmd+Z`).
- **Realtime Collaboration & Offline Merge (`packages/crdt-client`, `services/backend/src/realtime`)**: Yjs CRDT synced over Hocuspocus WebSockets with live cursors/selection outlines, IndexedDB offline persistence, commit-before-`Saved` acknowledgements, and recovery-copy protection on rejection or role demotion.
- **Workspaces, Permissions & Sharing**: Email/password auth, workspaces, boards, server-enforced roles (`owner`, `editor`, `commenter`, `viewer`), share links (`/s/:token`), and guest join.
- **History & Comments**: Auto-compacted PostgreSQL snapshots + update log, manual/checkpoint/pre-restore version history with compensating-transaction restore, object-linked comments, `@mentions`, and unread notifications.
- **AI Facilitator (`services/backend/src/ai`)**: Async job queue powered by OpenRouter (`openrouter/free` + free fallbacks) supporting:
  - **Ask AI / Edit Board**: Create, modify (rename, recolor, move, resize), or delete existing diagrams and objects, tidy layouts, or add design critique notes.
  - **Text → Diagram**: Generate color-coded architecture diagrams from natural-language prompts.
  - **Cluster & Summarize**: Group selected stickies into labeled theme frames or summarize the board with action items.
  - All AI edits land as normal CRDT transactions—synced live to all peers and undoable via `Ctrl+Z` or **Undo AI result**.
- **Export & Templates**: Export boards to **SVG**, **PNG**, or **PDF**, and insert **Retro** or **User Journey** templates in one undoable step.

---

## Tech Stack

| Layer | Technology |
|---|---|
| **Frontend** | React 19, TypeScript, Vite, imperative Konva (`konva`) |
| **CRDT & Sync** | Yjs (`13.6.33`), Hocuspocus (`4.11.0`), `y-indexeddb` |
| **Backend** | Node.js 22+, Fastify, TypeScript, Zod |
| **Database** | PostgreSQL 16/18 (Neon in production) |
| **AI** | OpenAI-compatible OpenRouter API (`openrouter/free`) |
| **Monorepo** | `pnpm` workspaces |

---

## Project Structure

```text
apps/
  web/                  # React + Vite + Konva frontend
packages/
  board-schema/         # Canonical object Zod schemas, safeRead, repairBoard, SVG export, templates
  contracts/            # Frozen v1 API, gateway command, and AI proposal schemas
  crdt-client/          # Browser Yjs + Hocuspocus + IndexedDB + CountingWebSocket + UndoManager
services/
  backend/              # Fastify REST API, Hocuspocus /realtime, MutationGateway, persist queue, AI worker
infra/
  docker/               # Production Dockerfile & Fly.io config (fly.toml)
  migrations/           # Forward-only PostgreSQL migrations (001_initial.sql)
tests/
  eval-harness/         # Automated grader API verification
  scaffold/             # Workspace, lint, typecheck, and Yjs single-version checks
  migrations/           # PostgreSQL schema & least-privilege role tests
docs/                   # Engineering specs, ADRs, walkthrough, and deployment runbooks
```

---

## Local Development

### Prerequisites
- **Node.js** `>= 22.12`
- **pnpm** `10.34.10`
- **PostgreSQL** (local Docker or a Neon/Postgres URL in `.env`)

### Setup & `.env.example`
1. **Install dependencies and configure environment:**
   ```powershell
   pnpm install
   cp .env.example .env   # Copy template (no secrets committed); set DATABASE_URL, DATABASE_URL_WORKER, and AI_API_KEY
   ```
   See [.env.example](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/.env.example) for all 34 backend and 3 web environment variables.
2. **Build all packages and apply database migrations:**
   ```powershell
   pnpm build
   node --env-file=.env services/backend/dist/migrate.js
   ```
3. **Start the backend (API + Realtime + AI Worker on port `8080`):**
   ```powershell
   node --env-file=.env services/backend/dist/index.js
   ```
4. **Start the web dev server (port `5173`, proxies `/api` and `/realtime` to `8080`):**
   ```powershell
   pnpm --filter @mirro/web dev
   ```
5. Open `http://localhost:5173` in two browser windows to test realtime collaboration, AI facilitation, and offline merge.

---

## Verification & Quality Checks

```powershell
# Lint, strict TypeScript typecheck, and production builds
pnpm lint
pnpm typecheck

# Verify evaluation hooks are excluded from normal production builds
pnpm test:build-integrity

# Run unit & scaffold tests (no Docker required)
pnpm exec vitest run packages/board-schema/test packages/contracts/test packages/crdt-client/test services/backend/test/config.test.ts services/backend/test/realtime-envelope.test.ts services/backend/test/realtime-validation.test.ts services/backend/test/auth-unit.test.ts services/backend/test/ai-unit.test.ts

# Run full suite including PostgreSQL integration tests (requires Docker or TEST_DATABASE_URL)
pnpm test
pnpm test:migrations
```

---

## Documentation

- [ARCHITECTURE.md](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/ARCHITECTURE.md) — System architecture, data flows, deployment topology, and tradeoffs.
- [docs/walkthrough.md](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/docs/walkthrough.md) — File-by-file code walkthrough.
- [docs/api-contract.md](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/docs/api-contract.md) — REST, WebSocket, and evaluation hook contracts.
- [docs/deployment-runbook.md](file:///c:/Users/shiva/Downloads/mirro-engineering-docs/mirro-engineering-docs/docs/deployment-runbook.md) — Vercel + Fly.io + Neon deployment guide.
