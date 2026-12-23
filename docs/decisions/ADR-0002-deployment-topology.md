# ADR-0002 — Deployment topology (Vercel + single persistent backend)

Status: Accepted (rev 2). Rev 2 records the spike S5 deployment verification and production follow-ups (`docs/deployment-report.md`); the topology itself is unchanged.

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

## Amendment (rev 2, 2026-12-23) — spike S5 findings

Live verification on Vercel (project `mirro`), Fly.io (app `mirro`, machine `83d3252a195018`, region `iad`) and Neon PostgreSQL (`us-east-2`) confirmed the topology: Vercel `/api/*` rewrite preserves method, status, headers (including `Authorization`) and the 256 KB body limit; the Vercel-hosted page connects directly to `wss://<backend>/realtime` (Vercel rejected `wss://<vercel-host>/realtime` with HTTP 200 HTML, so the app never uses it); Origin allowlist and CSP work; 4 MB sync frames, brotli and `permessage-deflate` work; restart reconnect was 4.26 s after `/readyz` was healthy with no lost or duplicate `Saved` objects; eval hooks and normal-build lock behave as specified; no secret appears in the web bundle and `AI_API_KEY` exists only on the backend (V1–V4, V7–V14 pass; see `docs/deployment-report.md`).

Production constraints recorded from S5 (no topology change):

1. **Always-on requires billing or another host.** Fly trial Machines are force-stopped every 5 minutes ("Trial machine stopping. To run for longer than 5m0s, add a credit card...") and restarted ~15–20 s later. This blocked V5 (15-minute idle socket/heartbeat: 14 pings over 260 s before the stop; page reconnected in 9.7 s, >5 s criterion) and the no-sleep precondition of V6 on the supplied account (after the 30-min wait all first calls returned 200 but took 4.7–10.3 s, and the machine had been restarted at 13:39:38 → 13:39:56 UTC rather than staying up). Before the evaluation deployment, add a Fly payment method or use a paid always-on host, then re-run V5/V6 from a stable runner.
2. **Colocate backend and database.** The supplied Neon project is in `us-east-2` while Fly's nearest available region is `iad` (`ord` is deprecated and cannot create resources); measured DB query latency was ~12.7 ms across regions. For production, create Neon in `us-east-1` to match Fly `iad`, or run the backend in `us-east-2`, then re-run V10.
3. **Health checks and DB warmth.** Using `GET /readyz` (which runs `SELECT 1`) as the Fly health check keeps Neon warm every 15 s, satisfying "disable scale-to-zero or warm it" only while the machine is actually running. The production backend should keep `/healthz` liveness for the platform check and use `/readyz` for readiness/diagnostics, and disable Neon scale-to-zero on the evaluation database or use a deliberate warm ping.
4. **Preview isolation.** Vercel preview deployments are protected by Deployment Protection by default and Fly rejects preview origins with `403 forbidden_origin`, but the preview build still rewrites `/api/*` to the production backend. Production config must give previews a separate backend/database or omit the API rewrite and realtime env for preview deployments.
5. **Vercel CLI on Windows.** `vercel build` failed locally with `spawn cmd.exe ENOENT`; source deploys (`vercel deploy --prod --yes`) work. Use CI/dashboard or the JS CLI entrypoint for scripted deploys.
