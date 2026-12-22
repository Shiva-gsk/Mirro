# Mirro — Deployment Verification (Vercel web + persistent backend)

Purpose: prove the topology in ADR-0002 works end to end before building on it (spike S5), and re-run before every submission. Record results in `docs/deployment-report.md` (table at the bottom).

## Facts this checklist is built on
- Vercel serves the SPA and rewrites `/api/*` to the backend. **Vercel cannot proxy WebSocket upgrades**, so the browser connects to `wss://<backend-host>/realtime` directly.
- `VITE_*` variables are baked in at build time. Changing `VITE_REALTIME_URL` or `VITE_EVAL_MODE` requires a redeploy of the web app.
- The realtime URL must never be derived from `location.host`.

## Checks
| # | Check | Pass criteria |
|---|---|---|
| V1 | REST through the Vercel rewrite | `Authorization` header preserved; 200/201/202/204/400/401/403/404/409/503 pass through unchanged; JSON bodies up to the 256 KB limit work; added latency recorded (p50/p95 vs direct backend) |
| V2 | Direct WSS from a Vercel-hosted page | Page at the production Vercel URL connects to `wss://<backend>/realtime`, authenticates, syncs two browsers |
| V3 | Origin and CSP | Production origin on `ALLOWED_ORIGINS`; connection from any other origin is refused; `Content-Security-Policy` in `vercel.json` allows `connect-src 'self' https://<backend> wss://<backend>`; no mixed-content warnings |
| V4 | Negative control | `wss://<vercel-domain>/realtime` does not work and the app never uses it |
| V5 | Idle and keepalive | An idle socket stays up for 15 min with a 20 s heartbeat; if the host drops it, the client reconnects within 5 s and shows Offline then Saved |
| V6 | No sleeping | After 30 min of no traffic, first REST call < 500 ms and first WebSocket connect < 1 s; DB first-query latency recorded (disable scale-to-zero or warm it) |
| V7 | Large sync frame | A 4 MB offline-merge sync (step2) passes through the host's proxy without disconnects |
| V8 | Compression | Static assets served with brotli; `permessage-deflate` negotiated on the socket; compressed vs raw snapshot size recorded |
| V9 | Restart behavior | Restart the backend machine during a 2-browser session: clients reconnect < 5 s with backoff, nothing shown as Saved is lost, no duplicate objects |
| V10 | Region and latency | Backend and DB in the same region; RTT from the web edge, from India, and from one US/EU location recorded; WebSocket handshake time recorded |
| V11 | Eval flags | `GET /api/config` returns `eval_mode: true`; `POST /api/eval/session` works through the rewrite; `window.__mirro` and the DOM mirror exist only in the evaluation build |
| V12 | Production build lock | The non-eval build has no `__mirro`, no `board-objects` mirror, and `/api/eval/session` returns 404 (see `testing-strategy.md` §14) |
| V13 | Preview deployments | Preview URLs either match the preview origin pattern or are rejected clearly; preview builds never point at the production database |
| V14 | Secrets | No secret appears in the Vercel client bundle; `AI_API_KEY` exists only on the backend/worker role |

## Procedure
1. Deploy the backend (Fly or alternative) and Postgres; run migrations; confirm `/readyz`.
2. Deploy the web app with `VITE_REALTIME_URL`, `VITE_EVAL_MODE`, and the `vercel.json` rewrite and CSP.
3. Run `tests/eval-harness` against the Vercel URL (`BASE_URL`) and the backend WebSocket (`REALTIME_URL`).
4. Walk V1–V14 and fill the table.

## `docs/deployment-report.md` template
| # | Date | Result (pass/fail) | Measurements | Notes |
|---|---|---|---|---|
