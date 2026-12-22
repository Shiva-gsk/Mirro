# Mirro — Environment Variables

A complete `.env.example` mirroring this table must exist at the repo root. Never commit real values.

## Backend (`services/backend`)
| Variable | Default | Description |
|---|---|---|
| `NODE_ENV` | `development` | |
| `PORT` | `8080` | HTTP + WebSocket port |
| `DATABASE_URL` | — | Pooled Postgres URL (app) |
| `DATABASE_DIRECT_URL` | — | Direct URL for migrations |
| `ALLOWED_ORIGINS` | — | Comma-separated web origins (CORS + WebSocket Origin check) |
| `PUBLIC_WEB_URL` | — | Used to build share links (`/s/<token>`) |
| `EVAL_MODE` | `false` | Enables `/api/eval/session` and eval-token behavior |
| `SESSION_TTL_HOURS` | `168` | Session/eval token lifetime |
| `BODY_LIMIT_BYTES` | `262144` | |
| `YJS_UPDATE_LIMIT_BYTES` | `1048576` | Max incremental Yjs update |
| `YJS_SYNC_STEP2_LIMIT_BYTES` | `5242880` | Max sync-step2 (offline merge) |
| `MAX_OBJECTS_PER_BOARD` | `10000` | |
| `WS_FLUSH_INTERVAL_MS` | `100` | Write-behind flush (D2) |
| `COMPACT_EVERY_UPDATES` | `200` | |
| `COMPACT_IDLE_MS` | `30000` | |
| `AI_BASE_URL` | `https://openrouter.ai/api/v1` | OpenAI-compatible endpoint |
| `AI_API_KEY` | — | Required for AI features |
| `AI_MODEL` | (set to a tested model) | e.g. an OpenRouter model slug |
| `AI_FALLBACK_MODELS` | empty | Comma-separated |
| `AI_MAX_TOKENS` | `2000` | Per call |
| `AI_JOBS_PER_MIN_PER_USER` | `10` | |
| `AI_JOBS_PER_BOARD_CONCURRENT` | `3` | |
| `LOG_LEVEL` | `info` | |
| `REDIS_URL` | empty | Bonus only |
| `PROCESS_ROLE` | `all` | `api`, `worker` or `all` (ADR-0002) |
| `DATABASE_URL_WORKER` | — | Least-privilege role `mirro_ai`; required for `worker`/`all` |
| `WORKER_CONCURRENCY` | `2` | Parallel AI jobs |
| `AI_JOB_TIMEOUT_MS` | `90000` | Hard per-job limit |
| `SNAPSHOT_KEEP` | `3` | Snapshots retained per board |
| `UPDATE_TAIL_KEEP` | `1000` | Log rows kept below the latest snapshot |
| `VERSION_AUTO_KEEP` | `50` | Auto checkpoints retained |
| `VERSION_AUTO_MAX_AGE_DAYS` | `30` | Auto checkpoint age cap |
| `BOARD_STORAGE_WARN_BYTES` | `26214400` | Log a warning above this per-board size |
| `WS_MAX_MSG_PER_SEC` | `100` | Per-connection message rate |

## Web (`apps/web`, Vercel)
| Variable | Description |
|---|---|
| `VITE_API_BASE` | Default `""` (same origin; `vercel.json` rewrites `/api/*`) |
| `VITE_REALTIME_URL` | `wss://<backend-host>/realtime` |
| `VITE_EVAL_MODE` | `true` only on the evaluation deployment. Build-time: changing it needs a web redeploy. Hooks also require backend `eval_mode: true` (`/api/config`) |

## `vercel.json` (sketch)
```json
{
  "rewrites": [
    { "source": "/api/:path*", "destination": "https://<backend-host>/api/:path*" },
    { "source": "/((?!api/).*)", "destination": "/index.html" }
  ]
}
```

## Fly.io (sketch)
`fly.toml`: `auto_stop_machines = false`, `min_machines_running = 1`, health check on `/readyz`, internal port 8080, secrets set with `fly secrets set`.

## Local
`docker compose up` starts Postgres and the backend; `pnpm --filter web dev` starts the web app. `pnpm seed` creates demo data. `pnpm seed:board2000` creates the 2,000-object benchmark board.
