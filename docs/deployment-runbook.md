# Mirro — Deployment Runbook (S5 spike topology)

This is the working runbook proven by S5 on 2026-12-23. It covers the throwaway `tests/spikes/s5` hello deployment (Vercel + Fly + Neon). Production T1.1+ replaces the hello server and web page; the topology, commands, checks and safety rules carry forward.

Do not paste secret values into this file, shell history, logs, issues or commits. Secrets live only in `.env.s5.local` (gitignored) locally and in the host secret stores (Fly secrets, Vercel project env). The Vercel project must contain only `VITE_*` values; the backend database URL and AI key belong only on Fly.

## 1. Topology and live URLs (S5 reference deployment)

| Component | Value |
|---|---|
| Backend host | Fly.io app `mirro`, org `personal`, region `iad`, single machine `83d3252a195018`, shared-cpu-1x / 512 MB, no auto-stop, `min_machines_running = 1` |
| Backend URL | `https://mirro.fly.dev` |
| Realtime URL | `wss://mirro.fly.dev/realtime` |
| Web production | Vercel project `mirro` (team `shiva-gsks-projects`), `https://mirro-seven-dusky.vercel.app` |
| Web preview | `https://mirro-ojn7jdtpm-shiva-gsks-projects.vercel.app` (Vercel Deployment Protection on; `VITE_EVAL_MODE=false`) |
| PostgreSQL | Neon PostgreSQL 18.7, region `us-east-2`; pooled URL for the app, direct URL for migrations |
| Schema | `infra/migrations/001_initial.sql` applied (`schema_migrations` has `001_initial`); S5 creates disposable `s5_hello_objects` on demand |

Region note: Fly's `ord` region is deprecated and cannot provision new resources, so the nearest available Fly region to the supplied Neon `us-east-2` project is `iad` (Ashburn). This is a cross-region deployment (`iad` ↔ `us-east-2`); see `docs/deployment-report.md` V10. For production, either create the Neon project in `us-east-1` to match Fly `iad`, or run the backend on a host in `us-east-2`.

Vercel cannot proxy WebSocket upgrades. `vercel.json` rewrites `/api/:path*` to `https://mirro.fly.dev/api/:path*`; the browser connects directly to `VITE_REALTIME_URL` (`wss://mirro.fly.dev/realtime`). The realtime URL is never derived from `location.host`.

## 2. Prerequisites

- Repository root on Windows PowerShell 5.1 (or equivalent shell), Node >= 22.12, pnpm 10.34.10.
- Docker locally only if using the ephemeral PostgreSQL test helper without `TEST_DATABASE_URL`.
- `flyctl` (installed for S5 at `%TEMP%\opencode\flyctl\flyctl.exe`), Vercel CLI (S5 used pure-JS `vercel@65.16.0`; `vercel.cmd` works when invoked through `cmd.exe`), Playwright Chromium or system Chrome for the live browser checks.
- Local `.env.s5.local` (gitignored) with:
  - `VERCEL_TOKEN` — Vercel account token; must have access to team `shiva-gsks-projects`.
  - `FLY_IO_TOKEN` — mapped to `FLY_API_TOKEN` for `flyctl`.
  - `OPENROUTER_API_KEY` — mapped to Fly secret `AI_API_KEY`.
  - `DATABASE_URL` — Neon pooled connection string used by the backend.
  - `DATABASE_DIRECT_URL` — Neon direct connection string used for migrations.
- Project identifiers for the Vercel CLI env:
  - `VERCEL_ORG_ID=team_5Z3mSlC0j8ht19Lf8XdNhdDK`
  - `VERCEL_PROJECT_ID=prj_Wa3rYrBQwA3Rw22mQPG6nUoIi4Aj`

Load secrets into the current PowerShell process without printing them:

```powershell
$envFile = Get-Content .env.s5.local
function Get-LocalEnvValue([string]$key) {
  (($envFile | Where-Object { $_ -match "^\s*$key\s*=" }) -replace "^\s*$key\s*=\s*", "") -replace '^["'']|["'']$', ''
}
$env:VERCEL_TOKEN = Get-LocalEnvValue 'VERCEL_TOKEN'
$env:FLY_API_TOKEN = Get-LocalEnvValue 'FLY_IO_TOKEN'
```

## 3. Database (Neon)

1. Use the pooled URL (`DATABASE_URL`) for the application and the direct URL (`DATABASE_DIRECT_URL`) for migrations.
2. Apply the forward-only production schema from a clean machine:

```powershell
$env:DATABASE_DIRECT_URL = Get-LocalEnvValue 'DATABASE_DIRECT_URL'
pnpm db:migrate
```

3. Confirm the migration marker and tables. S5 verified PostgreSQL 18.7 and all 16 production tables from `001_initial`.
4. The S5 hello server runs `CREATE TABLE IF NOT EXISTS s5_hello_objects (...)` idempotently. That table is spike-only and must not be treated as production schema; drop it before launch if desired:

```sql
DROP TABLE IF EXISTS s5_hello_objects;
```

Pooled connections must use TLS (`sslmode=require`/`verify-full` as Neon provides). Do not enable scale-to-zero on the evaluation database unless V5/V6 are re-tested; the Fly health check on `/readyz` currently issues a DB query every 15 s and keeps Neon warm.

## 4. Backend (Fly.io)

Config: `tests/spikes/s5/deploy/fly.toml`; Dockerfile: `tests/spikes/s5/deploy/Dockerfile` (Node 22 alpine, `npm install --omit=dev`, runs `hello-server.mjs` on port 8080).

1. Create the app once (only if it does not exist):

```powershell
$fly = Join-Path $env:TEMP 'opencode\flyctl\flyctl.exe'   # or flyctl on PATH
& $fly apps create mirro --org personal
```

2. Set backend secrets directly from the local env file values (never echo them):

```powershell
$dbUrl = Get-LocalEnvValue 'DATABASE_URL'
$aiKey = Get-LocalEnvValue 'OPENROUTER_API_KEY'
$wsToken = '<existing S5_WS_TOKEN from the password manager or local secret store>'
& $fly secrets set -a mirro "DATABASE_URL=$dbUrl" "S5_WS_TOKEN=$wsToken" "AI_API_KEY=$aiKey" --stage
```

The S5 `S5_WS_TOKEN` is a 48-hex-character value stored only in Fly secrets; web clients obtain tokens from `POST /api/eval/session` at runtime and never bake them into the bundle. If recreating the deployment from scratch, generate a fresh token without printing it into a committed file:

```powershell
$wsToken = node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))"
```

`AI_API_KEY` exists only on the backend; Vercel has no AI or database keys.

3. Deploy from the repository root (source build on Fly; `--ha=false` keeps a single machine; no auto-stop):

```powershell
& $fly deploy --config tests/spikes/s5/deploy/fly.toml --remote-only --ha=false --app mirro
```

4. Verify health and config through the public Fly URL:

```powershell
Invoke-RestMethod https://mirro.fly.dev/healthz   # {"ok":true}
Invoke-RestMethod https://mirro.fly.dev/readyz    # {"ok":true,"db":"ok","db_ms":...,"role":"all","region":"iad"}
Invoke-RestMethod https://mirro.fly.dev/api/config # {"eval_mode":true,"ai_enabled":false}
```

5. Restart without changing the image (used by V9):

```powershell
& $fly status --json -a mirro   # read Machines[0].id
& $fly machine restart <machine-id> -a mirro --skip-health-checks
```

The `fly.toml` health check is `GET /readyz` every 15 s with a 5 s timeout. `/readyz` runs `SELECT 1` and creates the spike table if needed; this is what keeps the machine and Neon warm during V6. Keep `auto_stop_machines = "off"` and `min_machines_running = 1` for the evaluation deployment. **Billing check:** the supplied Fly account is on a trial without a payment method, and Fly force-stops the machine every ~5 minutes (`Trial machine stopping. To run for longer than 5m0s, add a credit card...`) and restarts it ~15–20 s later. That setting alone is not enough; before running V5/V6 or the evaluation deployment, confirm the account can stay up unattended (payment method / paid plan or another always-on host).

`ALLOWED_ORIGINS` in `fly.toml` is currently the production Vercel origin only (`https://mirro-seven-dusky.vercel.app`). If a new web domain or preview origin must be accepted, add it explicitly and redeploy; do not use a wildcard.

## 5. Web (Vercel)

Project root is `tests/spikes/s5/web` (plain Vite page, `buildCommand: vite build`, `outputDirectory: dist`). `vercel.json` contains:

- rewrite `/api/:path*` → `https://mirro.fly.dev/api/:path*`;
- SPA fallback excluding `/api/`;
- `Content-Security-Policy` with `connect-src 'self' https://mirro.fly.dev wss://mirro.fly.dev` (no `ws://` or `http://`), plus `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`.

Project env (set via Vercel dashboard/API/CLI; values are build-time for `VITE_*`):

| Key | Production | Preview |
|---|---|---|
| `VITE_REALTIME_URL` | `wss://mirro.fly.dev/realtime` | `wss://mirro.fly.dev/realtime` |
| `VITE_EVAL_MODE` | `true` | `false` |

Changing either value requires a new deployment. Never set `DATABASE_URL`, `DATABASE_DIRECT_URL`, `AI_API_KEY`, `OPENROUTER_API_KEY`, `FLY_IO_TOKEN` or `VERCEL_TOKEN` in Vercel.

Deploy from `tests/spikes/s5/web` with the CLI. On Windows, `vercel build` failed with `spawn cmd.exe ENOENT`; source deploys (`vercel deploy --prod --yes`) build remotely and worked:

```powershell
$vercel = Join-Path $env:TEMP 'opencode\vercel65\node_modules\vercel\dist\vc.js'
$env:VERCEL_ORG_ID = 'team_5Z3mSlC0j8ht19Lf8XdNhdDK'
$env:VERCEL_PROJECT_ID = 'prj_Wa3rYrBQwA3Rw22mQPG6nUoIi4Aj'
node $vercel deploy --prod --yes --token $env:VERCEL_TOKEN
node $vercel deploy --yes --token $env:VERCEL_TOKEN   # preview, uses VITE_EVAL_MODE=false
```

If `vercel` is installed as a `.cmd` shim, invoke it through `cmd.exe /d /s /c` (as `verify-live.mjs` does) instead of calling the `.cmd` directly from PowerShell.

Verify the production deployment:

```powershell
$web = 'https://mirro-seven-dusky.vercel.app'
(Invoke-WebRequest "$web/" -UseBasicParsing).Headers['Content-Security-Policy']
(Invoke-WebRequest "$web/api/config" -UseBasicParsing).Content
```

The preview URL is protected by Vercel Deployment Protection (public requests get the Vercel auth/protected page, not the app HTML). To inspect the preview bundle for verification, use `vercel curl <url> --yes` (or bypass protection through the dashboard). Preview access is not public by design; keep Deployment Protection enabled.

Before committing or handing off, remove the local Vercel link directory (it contains local env/OIDC metadata; it is gitignored but should not be left behind):

```powershell
Remove-Item -Recurse -Force tests/spikes/s5/web/.vercel -ErrorAction SilentlyContinue
```

## 6. Local S5 tests

```powershell
pnpm test:spike-s5
```

Runs `tests/spikes/s5/hello.test.mjs` (real local HTTP/WS/PostgreSQL, ephemeral local PostgreSQL 16 unless `TEST_DATABASE_URL` is set) and `tests/spikes/s5/web.test.mjs` (builds eval and normal Vite bundles, checks eval markers/secrets/CSP/rewrite). CI job `spike-s5` uses `postgres:16`.

## 7. Live verification (V1–V14)

Run from the repository root after both deployments are healthy. The harness does not print secrets; it uses `.env.s5.local` only for the V14 secret scan and DB uniqueness check.

```powershell
$env:S5_FLYCTL = Join-Path $env:TEMP 'opencode\flyctl\flyctl.exe'
$env:S5_VERCEL_CLI = Join-Path $env:TEMP 'opencode\vercel65\node_modules\vercel\dist\vc.js'
$env:S5_PREVIEW_URL = 'https://mirro-ojn7jdtpm-shiva-gsks-projects.vercel.app'
$env:S5_VERIFY_OUT = Join-Path $env:TEMP 's5-live-result.json'
node tests/spikes/s5/verify-live.mjs
```

- Runs V1–V4, V7–V14 (restart uses `fly machine restart`; expects reconnect < 5 s after backend ready, no lost/duplicate Saved objects).
- Writes raw JSON results to `$S5_VERIFY_OUT` if set, and prints a summary.
- Requires `window.__s5` on the production page (the deployed eval build exposes it; preview/normal builds do not need it for V12/V13 checks).
- V10 compares Fly region to the Neon region parsed from `DATABASE_URL`; it records `sameRegion` and warns in the note when the supplied Neon project is not in the Fly region.

Long wall-clock checks (keep external traffic off the backend during the 30-minute sleep; the Fly health check continues to run):

```powershell
$env:S5_IDLE_OUT = Join-Path $env:TEMP 'mirro-s5-idle-result.json'
node tests/spikes/s5/idle-check.mjs
```

- V5 keeps a real production page and a raw authenticated WebSocket idle for 15 minutes, counting 20-second ping frames and checking the page status history (Connected/Saved without a drop, or Offline → Saved reconnect within 5 s if the host drops it).
- V6 closes all clients, waits 30 minutes with no external traffic, then times the first REST call, WebSocket connect/auth sync and `/readyz` DB query. Because Fly's `/readyz` health check runs every 15 s and queries PostgreSQL, the database is kept warm; if a cold-database measurement is required, temporarily switch the health check to `/healthz` or disable Neon scale-to-zero and record the caveat.
- **Expected failure on the supplied Fly trial account:** `idle-check.mjs` exits 1 with V5 `passed:false` (~14 heartbeats before the forced stop, page reconnect >5 s) and V6 `passed:false` (first calls 4.7–10.3 s; machine restarted during the 30-minute wait). Check `fly logs -a mirro` for `Trial machine stopping` before treating this as an app regression. Re-run from a stable runner after fixing billing/host; the 2026-12-23 measurements are in `docs/deployment-report.md`.

## 8. Teardown / production handoff notes

- S5 code under `tests/spikes/s5` is throwaway reference code. Production `services/backend` and `apps/web` must not import it; `s5_hello_objects` is not production schema.
- The hello backend returns the shared `S5_WS_TOKEN` for all eval roles. Production auth/eval sessions must mint distinct per-role tokens and never reuse this spike token.
- Decide the production region pairing before T1.1: Neon `us-east-1` with Fly `iad`, or backend in `us-east-2`. Record the decision/measurements in the deployment report.
- Preview deployments currently rewrite `/api/*` and point `VITE_REALTIME_URL` at the production backend. Vercel Deployment Protection and the backend `Origin` allowlist prevent preview pages from using the production API/DB through a browser, but production hardening should give previews a separate backend/database or omit the API rewrite/env for preview. Re-run V1–V14 before every submission.
