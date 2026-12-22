# ADR-0002 — Deployment topology (Vercel + single persistent backend)

Status: Accepted.

## Context
The final deployment target for the web app is Vercel. Vercel functions are short-lived and cannot host long-lived WebSocket servers, so the Yjs realtime service cannot run there. The grader needs a public URL with the eval hooks enabled, and WebSocket/REST calls must not hit a sleeping instance.

## Decision

| Component | Host | Notes |
|---|---|---|
| `apps/web` (Vite React SPA) | Vercel | Static build. `vercel.json` rewrites `/api/*` to the backend and falls back to `index.html`. |
| `services/backend` (Fastify API + Hocuspocus realtime + AI worker; one image started with `PROCESS_ROLE=api`, `worker` or `all`) | Always-on container host | Default: Fly.io with `auto_stop_machines = false`, `min_machines_running = 1`. Alternatives: Railway, Render (paid), small VM + Caddy. |
| PostgreSQL | Managed (Neon or Supabase) | Use the pooled URL for the app and the direct URL for migrations. Avoid scale-to-zero on the eval database or warm it with a health ping. |
| Redis | Not deployed in the core build | Added only for the two-instance bonus. |

- **REST:** the browser calls same-origin `/api/...`; Vercel rewrites to `https://<backend>/api/...`. Graders therefore use one base URL.
- **WebSocket:** the browser connects directly to `wss://<backend-host>/realtime` (`VITE_REALTIME_URL`). Vercel cannot proxy it. The backend enforces an `Origin` allowlist.
- **SSE (optional):** also connects directly to the backend. Polling is the required baseline for notifications and AI progress.
- **Auth:** bearer tokens in the `Authorization` header (REST) and in the Hocuspocus auth message (WS). No cross-domain cookies.
- **Docker:** one `infra/Dockerfile` for `services/backend` and one `docker-compose.yml` for local development (backend + postgres, optional redis profile). No Dockerfile for `apps/web`.

## Module boundaries and process roles
Modules: `src/api`, `src/realtime`, `src/ai`, `src/gateway`. One Docker image, started with `PROCESS_ROLE`:
- `api`: REST + WebSocket + gateway + the AI **fallback applier** and job sweepers. Holds no LLM key.
- `worker`: AI job runner only. No public port, no WebSocket, no gateway, no write access to board tables (see ADR-0003, "Execution isolation").
- `all` (default for a single small machine): both roles in one process; AI jobs still run in a bounded `worker_threads` pool so a hung or memory-hungry job cannot block the realtime event loop.
Recommended production shape if the host allows two process groups: `api` and `worker` as separate groups of the same app. The `MutationGateway` stays an in-process interface (it can be split into an internal service later). There is no internal HTTP mutation endpoint.

## Consequences
- Simpler deploy and no public "internal" endpoints.
- The backend is a single point of failure in the core build; acceptable for evaluation. The two-instance bonus is additive (ADR-0006 if built).
- AI jobs use a Postgres-backed queue (`FOR UPDATE SKIP LOCKED`) executed by the worker role (a thread pool inside the process when `PROCESS_ROLE=all`). No BullMQ in the core build.
- `VITE_EVAL_MODE` (web) and `EVAL_MODE` (backend) must both be set on the evaluation deployment.
- WebSocket reachability from the Vercel-hosted page, CSP, idle timeouts, restarts and no-sleep behavior must be proven with `docs/deployment-verification.md` (spike S5) before building on this topology.
