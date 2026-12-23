# Mirro — Phase 0 Spike Report (S1–S5)

- **Date:** 2026-12-23
- **Scope:** Phase 0 exit criteria in `docs/backlog.md` §2: all five spikes report, ADRs amended, contracts frozen at v1.
- **Status:** S1–S4 proven and accepted. S5 live topology verified end to end for V1–V4 and V7–V14; **V5/V6 are blocked by the Fly trial account force-stopping the machine every 5 minutes** (environment/billing, not an app defect). See §6.
- **Contract v1:** frozen at `1.0.0` — `docs/contracts-v1.md`, `CONTRACT_VERSION` in `@mirro/contracts`, guarded by `packages/contracts/test/contract-v1.test.ts`.
- **Production rule:** spike code under `tests/spikes/**` is throwaway reference; production modules must not import it. Each task ports only the proven seams.

## 1. Summary

| Spike | Question | Verdict | Primary evidence | Outputs |
|---|---|---|---|---|
| S1 Hocuspocus + persistence | Can Hocuspocus 4.11 + PostgreSQL provide validation-before-apply, raw update logging, explicit rejection close, per-connection sync counting, commit-before-ack, and gap-free two-process sequences? | **Proven** | `pnpm test:spike-s1` 12/12; mutation checks on lock, dedupe, explicit close, read-only | `docs/realtime-protocol.md`, ADR-0001 rev 5, `docs/plans/S1-hocuspocus-spike.md` |
| S2 Renderer | At 2,000 objects, is React-Konva or imperative Konva the better canvas renderer behind the adapter? | **Decision: imperative Konva** | 3 cold runs + 180-frame pan + CDP memory (`docs/render-decision.md`) | `docs/render-decision.md`, `docs/plans/S2-render-spike.md` |
| S3 AI apply/undo/fallback/revert | Can a validated fake proposal apply as one undoable tracked transaction, converge across two browsers, and fall back/revert safely from PostgreSQL? | **Proven** | `pnpm test:spike-s3` 11/11; marker, lease, fallback, revert and mutation checks | `tests/spikes/s3`, ADR-0004 rev 5, additive `createdAt` option |
| S4 Offline/reconnect/demotion | Does a real browser survive offline edit/reload/merge through `y-indexeddb`, and recover without data loss after role demotion? | **Proven** | `pnpm test:spike-s4` 5/5 with Playwright Chromium, Hocuspocus, PostgreSQL | `docs/plans/S4-offline-spike.md`, protocol notes (per-connection counters, `clearData`) |
| S5 Deployment | Does Vercel (rewrite + CSP) + Fly (WSS) + Neon work end to end for V1–V14? | **Partial: V1–V4, V7–V14 pass; V5/V6 blocked (Fly trial stops every 5 min)** | `docs/deployment-report.md`, `docs/deployment-runbook.md`, `pnpm test:spike-s5` 9/9 | live URLs, deploy runbook, ADR-0002 rev 2 |

## 2. S1 — Hocuspocus and persistence contract (proven)

- Read-only connections drop writes while still hitting `beforeHandleMessage`; raw hook bytes are the wire envelope and the extracted payload equals `onChange.update`.
- Direct server transactions broadcast to clients (`origin=local` + context); awareness does not fire `onChange`.
- Throwing in `beforeHandleMessage` alone leaves the socket open; rejection must explicitly close the raw WebSocket with code `4400` and then throw. The provider may emit duplicate close callbacks.
- `outgoingMessage` cannot count Sync Step 2; the client counts with a `WebSocket` `send` wrapper (also exercised in Chromium in S4).
- Stateless `saved` reaches only the target connection; it is sent after commit.
- Persistence: FIFO batching, duplicate re-send / within-batch dedupe, duplicate-only batches no-op; `boards` row lock (`FOR UPDATE`) before dedupe allocates gap-free, commit-ordered sequences in two processes; `pg_notify` is spike-only (production uses in-process fan-out).
- **T1.2/T1.7/T1.8 must own:** production validation stages (0–3), snapshot + tail loading, compaction, retries/fault injection, per-connection reset semantics, and recovery reset paths.

## 3. S2 — Canvas renderer decision

- **Decision:** imperative Konva behind the renderer adapter; React remains for shell/panels. `react-konva` is spike-only and must not enter `apps/web`.
- **Benchmark (2,000 mixed objects → 2,900 primitives, 3 runs, local headless Chrome):**
  - Cold ready: React-Konva 291.367 ms vs imperative 254.267 ms (ratio 0.98).
  - Pan (180 frames): mean draw work React-Konva 30.551 ms vs imperative 32.029 ms; p95 frame interval 41.7 vs 41.733 ms. **Both miss the unoptimized 60 fps budget**, so the decision rule rejected React-Konva on the 1.504× JS heap ratio (6.53 MB vs 4.34 MB).
  - Snapshot sizing: 2,000-object Yjs state 811,780 bytes raw / 143,206 bytes gzip (ratio 0.176) with fixed full-width client ID; log row overhead excluded.
- **Follow-up:** T2.1/T5.1 must add culling, text deferral/layer caching and re-benchmark deployed. No CI perf gate yet.

## 4. S3 — AI apply, undo, fallback and revert (proven)

- Validated apply writes marker + creates + patches in one Yjs transaction/update; local `UndoManager` over `objects` undoes the whole AI change in one step while keeping the marker; redo restores; remote undo stacks ignore AI changes.
- Idempotency/staleness: marker-present re-apply is a no-op; existing/tombstoned IDs skipped; all-stale apply is a no-op without marker; malformed proposals rejected before mutation; UUIDv5 IDs deterministic and distinct.
- DB/fallback/revert: single-winner claim with lease + fencing token; role checks (403 non-requester/viewer/demoted); sweeper handles pending/expired/stale `server_applying`; fallback applies through a direct server transaction with `via:"server"`, outside requester undo; undo-before-lost-report is recognized by the marker and not re-applied; all-stale fallback yields `skipped` with no marker; revert tombstones created IDs once and restores only untouched fields, preserving later user edits; gateway failure leaves job `applied` with doc unchanged.
- **Additive contract change:** optional finite `createdAt` accepted on `strictBoardObjectDraftSchema` (proposal creates); REST create still strips it.
- **Limitations:** provider clients stand in for browser tabs; spike ordering mutates doc then DB (production gateway commits then publishes); no Stage-2 marker write-once validation (T1.7); no HTTP/UI.

## 5. S4 — Offline, reconnect and demotion recovery (proven)

- Real browser offline edit + `y-indexeddb` reload + merge with online peer converges across both pages, server doc and replayed PostgreSQL `board_updates` with no duplicates.
- Status history proves `Saved > Saving > Saved` for a held-ack edit and `Offline > Saving > Saved` after reload/reconnect; journal clears only when the ack covers all sent messages.
- Demotion while offline: reconnect authenticates `readonly`; offline edits never enter server doc/peer/log; client writes recovery copy (journal + affected objects, no tokens) before clearing local doc/persistence, resets to a fresh `Y.Doc`/new clientID, converges read-only and shows the recovery banner/download. Failed recovery write keeps local data and never shows `Saved`.
- Storm test: three offline/online cycles converge; duplicate wire sends produce one `board_updates` row (`unique update_id`) and the ack clears the journal.
- **Findings:** ack counters must be per connection (`n` resets per socket) and the browser counts via a `WebSocket` `send` wrapper (Chromium parity); `IndexeddbPersistence.clearData()` does not await `deleteDB` (explicitly await deletion); Playwright fulfilled shells + loopback WS need Local Network Access check flags.
- **Limitations:** single-tab reset only; no service worker (offline shell from disk); no 4400 reset path; no Reapply UI; recovery banner in-memory for the tab; no recovery-write retry loop; no Fastify/eval harness.

## 6. S5 — Deployment topology live verification

**Live environment:** Vercel project `mirro` (production `https://mirro-seven-dusky.vercel.app`, preview `https://mirro-ojn7jdtpm-shiva-gsks-projects.vercel.app`); Fly.io app `mirro` (machine `83d3252a195018`, region `iad`, port 8080, health check `/readyz`, `auto_stop_machines=off`, `min_machines_running=1`); Neon PostgreSQL 18.7 (`us-east-2`); migration `001_initial` applied (16 tables + `schema_migrations`); disposable `s5_hello_objects` spike table. Full measurements are in `docs/deployment-report.md`; deployment steps in `docs/deployment-runbook.md`.

| # | Check | Live result |
|---|---|---|
| V1 | REST through Vercel rewrite | **PASS** — all 10 statuses pass unchanged; 256 KB body accepted, over-limit 413; `Authorization` preserved (only hash echoed); added p95 +64 ms (Hyderabad→Vercel→Fly noisy; p50 negative is noise). |
| V2 | Direct WSS from Vercel page | **PASS** — two Playwright Chromium pages connected to `wss://mirro.fly.dev/realtime`, shared object synced with `Saved`. |
| V3 | Origin and CSP | **PASS** — allowed origin CORS 200; evil origin 403 REST and WS; CSP allows exactly `https://mirro.fly.dev` + `wss://mirro.fly.dev`; no mixed-content errors. |
| V4 | Negative control | **PASS** — `wss://mirro-seven-dusky.vercel.app/realtime` rejected (HTTP 200 HTML, no 101); app uses Fly WSS. |
| V5 | 15 min idle + 20 s heartbeat | **FAIL (environment)** — Fly trial force-stopped the machine at ~5 min; 14 pings over 260,211 ms (avg 20,016 ms), raw WS closed, page reconnected twice after restarts but `reconnectAfterDropMs` 9,713 ms (>5 s); no page/console errors. |
| V6 | 30 min no sleeping | **FAIL (environment)** — machine force-restarted every ~5 min (13:39:38 → 13:39:56 UTC during the wait), so there was no 30-min no-sleep window; first calls after the wait all returned 200 but took 10,326 ms (Vercel REST), 4,709 ms (direct REST), 5,745 ms (WS handshake), 1,526 ms (sync), `/readyz` 5,535 ms with DB query 13.39 ms. |
| V7 | 4 MB sync step2 | **PASS** — 4,194,304-byte payload acked `{bytes:4194304}`, round trip 12.87 s, socket stayed open; subsequent add saved. |
| V8 | Compression | **PASS** — JS asset brotli 3,313 vs 7,984 bytes (58.5%); `permessage-deflate` negotiated; snapshot 1,490 raw / 421 deflate estimate (71.7%). |
| V9 | Restart behavior | **PASS** — forced restart: backend down 8.03 s; both browsers reconnected 4.26 s after `/readyz` healthy (<5 s); status history Offline→Saved; pending object persisted; DB count 1 each, no duplicates. |
| V10 | Region and latency | **PASS\*** — backend `iad`, Neon `us-east-2` (not same region); DB `SELECT 1` ~12.7 ms; handshake p50 1,019.75 ms; Globalping Fly Mumbai 123.18 ms / Falkenstein 5.54 ms. **Follow-up:** pair regions before production. |
| V11 | Eval flags | **PASS** — `/api/config` `eval_mode:true`; eval session 201 exact keys via rewrite; `window.__mirro`, DOM mirror and badge active in production eval build. |
| V12 | Production build lock | **PASS\*** — normal build has no markers and `EVAL_MODE=false` → 404 proven in local real-HTTP/Vite tests; deployed preview bundle clean (fetched via `vercel curl`); no separate deployed non-eval backend. |
| V13 | Preview deployments | **PASS\*** — preview protected by Vercel Deployment Protection; preview origin rejected 403 by Fly REST/WS; preview bundle clean. **Deviation:** preview rewrite/env still target production backend. |
| V14 | Secrets | **PASS** — deployed bundle scanned for all secret values/patterns: 0 matches; Vercel env only `VITE_*`; Fly secrets `AI_API_KEY`, `DATABASE_URL`, `S5_WS_TOKEN`. |

**Key findings and required follow-ups:**

1. **Fly trial stops the machine every 5 minutes** (`"Trial machine stopping. To run for longer than 5m0s, add a credit card..."`; ~15–20 s downtime per cycle). This blocks V5/V6 and any always-on evaluation deployment: V5 measured 14 heartbeats before the forced stop and 9.7 s reconnect (>5 s), V6's first calls after the 30-min wait succeeded but took 4.7–10.3 s and the machine never stayed up 30 min. Before T1.6, add a Fly payment method or use a paid always-on host, then re-run `tests/spikes/s5/idle-check.mjs`; also investigate the first-connection latency from a stable runner.
2. **Region pairing:** use Neon `us-east-1` with Fly `iad`, or host the backend in `us-east-2`; re-run V10.
3. **Health checks:** keep `/healthz` for platform liveness and `/readyz` for DB diagnostics; disable Neon scale-to-zero on the eval DB or warm it deliberately. The spike's `/readyz` health check kept Neon warm only while the machine was up.
4. **Preview isolation:** previews must not rewrite `/api` or use the production realtime URL/DB; use a separate preview backend/DB or build-time config.
5. **Windows Vercel CLI:** `vercel build` fails with `spawn cmd.exe ENOENT`; source deploys via the pure-JS CLI work (documented in the runbook).
6. **Spike-only shortcuts:** eval session returns the shared `S5_WS_TOKEN` for all roles; `s5_hello_objects` is disposable; nothing in `tests/spikes/s5` may be imported by production.

## 7. ADR amendments

| ADR | Revision | Change |
|---|---|---|
| ADR-0001 | rev 5 | S1: explicit reject close before throw, counting WebSocket `send` wrapper, row-lock ordering before dedupe, `pg_notify` spike-only; S4: per-connection ack counters. |
| ADR-0002 | rev 2 | S5: live verification results; always-on billing requirement, region pairing, health-check/DB warmth, preview isolation, Windows CLI note. |
| ADR-0003 | unchanged | AI provider/worker decisions still valid; no S5 worker split exercised (`PROCESS_ROLE=all`). |
| ADR-0004 | rev 5 | S3: applied `set` comparison on revert, all-stale fallback `skipped` without marker, revert failure leaves `applied`, optional `createdAt`. |
| ADR-0005 | unchanged | Versioning/retention not exercised by S5; restore/backup remains Phase 3. |

## 8. Contract v1 freeze

Frozen at `1.0.0` (2026-12-23): see `docs/contracts-v1.md` for the frozen surface (`@mirro/contracts`, `@mirro/board-schema`, normative docs), additive-only rules, and the changelog. `CONTRACT_VERSION` and package versions are `1.0.0`; `packages/contracts/test/contract-v1.test.ts` guards the version and frozen export surface. Breaking changes require an ADR and contract `2.0.0`.

## 9. Phase 0 exit and Phase 1 gates

- **Exit criteria met:** five spike reports exist (this document + per-spike docs), ADRs amended (table above), contracts frozen at v1.
- **Open deployment blocker:** paid/always-on Fly (or alternative) must be enabled and V5/V6 re-run before the T1.6 evaluation deployment. Region pairing and preview isolation also belong to T1.6.
- **Phase 1 starts at T1.1/T1.2:** Fastify backend skeleton with config/logging/health/migrations, and realtime module using the S1/S4 proven seams (snapshot + tail load, write-behind log, validation/normalization, read-only connections, commit-before-ack, per-connection counters, recovery). Do not import `tests/spikes/**`.
- **Residual risks carried into Phase 1:** production port fidelity for validation Stage 0–3, BigInt sequence math, retry/unknown-commit paths, cross-tab recovery/reset, shutdown/unload draining, and Hocuspocus upgrades (spikes S1/S3/S4 stay green in CI).

## 10. Local verification (2026-12-23)

Final closeout run on 2026-12-23:

- `pnpm lint` — pass (0 errors).
- `pnpm typecheck` — pass (all workspace packages).
- `pnpm test` — pass (Vitest 107 tests in 8 files; scaffold 11 tests, including lint/typecheck subprocess checks).
- `pnpm build` — pass (web + packages).
- `pnpm test:build-integrity` — pass (normal build has no eval hooks; eval build has them).
- `pnpm test:migrations` — 16/16 pass.
- `pnpm test:spike-s1` — 12/12 pass.
- `pnpm test:spike-s2` — fixture/snapshot tests pass; benchmark runs and selects imperative Konva.
- `pnpm test:spike-s3` — 11/11 pass.
- `pnpm test:spike-s4` — 5/5 pass.
- `pnpm test:spike-s5` — 9/9 pass.
- Live S5: `verify-live.mjs` run `ebe480bc-mxzym0oh` V1–V4, V7–V14 pass; V5/V6 fail for the documented Fly trial environment blocker (`docs/deployment-report.md`).
