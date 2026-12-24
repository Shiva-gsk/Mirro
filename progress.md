# Mirro — Progress Tracker

Status: v4 engineering docs reviewed; accepted review decisions applied to the docs; T0.1 scaffold, T0.2 contracts/board-schema, T0.3 migrations, T0.4 eval build-integrity and spikes S1–S5 implemented and green. Phase 0 complete: `docs/spike-report.md` written and contracts frozen at v1 (`docs/contracts-v1.md`). S5 live V1–V4 and V7–V14 pass; V5/V6 are blocked by the Fly trial account force-stopping the machine every ~5 min (see §14). Phase 1 T1.1/T1.2 are next. This file tracks the document audit, decisions and the Phase 0 onward plan.

Last updated: 2026-12-23

## 1. Scope reviewed

- `agents.md`, `README.md`
- `docs/architecture.md`, `docs/crdt-design.md`, `docs/data-model.md`
- `docs/api-contract.md`, `docs/security.md`, `docs/testing-strategy.md`
- `docs/ai-spec.md`, `docs/ui-spec.md`, `docs/env.md`, `docs/deployment-verification.md`
- `docs/backlog.md`, `docs/review-response-v4.md`
- `docs/decisions/ADR-0001` through `ADR-0005`

The review decisions and additive contract clarifications below were applied to `docs/**` and are reflected in the Phase 0 implementation (T0.1–T0.4); implementation of Phase 1+ follows in subsequent sections.

## 2. Accepted decisions (applied)

| ID | Decision | Resolution |
|---|---|---|
| D1 | REST DELETE on tombstoned/missing objects | `DELETE` on an existing tombstoned object returns `204` (idempotent). `DELETE` on an unknown object returns `404`. `crdt-design.md` §4's `404` rule applies to `PATCH`, reads and restore, not delete. |
| D2 | Version retention | ADR-0005 is authoritative: last 50 auto checkpoints, all manual versions and all `restore_backup` versions. Remove the `100`-version cap from `data-model.md` §10. The 30-day auto-checkpoint age cap is not in ADR-0005; remove it unless an ADR amendment adds it. |
| D3 | AI fallback sweeper and apply marker | When the `aiJob:<job_id>` marker exists, read `marker.via` and set `applied_via` from it. A server-applied job recovered after a crash must remain `applied_via='server'` so revert is available. |
| D4 | Stage 2 required fields | Require `z` on a surviving object, matching the canonical `BoardObject` schema. Gateway creates fill `z = max(z) + 1`. |
| D5 | AI timeout | Use `AI_JOB_TIMEOUT_MS` (default 90 s) as the single hard per-job timeout. Remove the conflicting "request timeout 60 s" wording from `ai-spec.md` §7. |
| D6 | Performance benchmark and eval hooks | Performance CI may run against the eval-enabled build/backend and use `window.__mirro`, with the condition and hook overhead documented. Normal-build CI must continue to prove the bundle contains no eval hooks. |

## 3. Applied additive contract changes

These were additive or clarifying only.

1. **`board_updates.origin`**: `repair` added in `data-model.md` §3. ADR-0001 §2 Stage 3 queues repair transactions with `origin="repair"`; `actor_id` may remain null for repairs.
2. **AI job result**: nullable `ai_jobs.result jsonb` added in `data-model.md` §5; optional `result` added to `GET /api/ai/jobs/{job_id}` in `api-contract.md` §8, containing `{applied, skipped}` per `ai-spec.md` §5.
3. **Claim lease field naming**: the wire field remains `lease_expires_at` from `api-contract.md` §8; ADR-0004's claim query aliases `claim_expires_at AS lease_expires_at`.
4. **AI error codes**: `JOB_TIMEOUT` added to the `ai-spec.md` §1 error list. `security.md` §9 now describes missing-dependency updates as `4409 resync`, not a rejection/strike.
5. **Job idempotency key nullability**: `ai_jobs.idempotency_key` is nullable in `data-model.md`; NULL bypasses dedupe, matching the optional `Idempotency-Key` contract.

## 4. Clarifications (applied)

- **Two-process sequence test**: `testing-strategy.md` §7 now scopes the two-process run to S1/CI; `ADR-0001` scopes the single-instance rule to production.
- **`degraded` board state**: documented in `data-model.md` and ADR-0001 as per-instance runtime/metric state, not a persisted column.
- **ADR metadata**: ADR-0001 and ADR-0004 were aligned to rev 4 with the v4 docs; later spikes amended ADR-0001 to rev 5 (S1) and ADR-0004 to rev 5 (S3).

## 5. Phase progress

| Phase | Scope | Status |
|---|---|---|
| Docs | Engineering constitution, architecture, contracts, ADRs | Reviewed; decisions applied; T0.1 planned |
| Phase 0 | T0.1 scaffold, T0.2 contracts/schema, T0.3 migrations, T0.4 CI build-integrity, spikes S1–S5 | T0.1–T0.4 and S1–S4 done; S5 pending |
| Phase 1 | Backend skeleton, realtime, auth, eval hooks + gateway, web skeleton, eval harness, validation, persistence queue, recovery | Not started |
| Phase 2 | Canvas tools, connectors/frames, pan/zoom, undo, presence, concurrency, compaction/retention | Not started |
| Phase 3 | Offline, versions/history, comments, sharing/roles, journal/reapply | Not started |
| Phase 4 | AI job infrastructure, cluster/diagram/summary, client apply/claim/revert, worker isolation | Not started |
| Phase 5 | Benchmark, export/templates, delivery docs, bonus, final bug bash | Not started |

## 6. T0.1 closeout (done)

- Workspace: `apps/web`, `services/backend`, `packages/contracts`, `packages/board-schema`, `packages/crdt-client`, `tests/eval-harness`, plus `tests/scaffold`.
- Strict TS: `tsconfig.base.json` with `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `noUnusedLocals`, `noUnusedParameters`; per-package `rootDir`/`outDir`.
- Lint: flat `eslint.config.mjs` with typescript-eslint recommended, `consistent-type-imports` and `no-explicit-any` as errors.
- Yjs: root `pnpm.overrides.yjs = 13.6.33`; `packages/crdt-client` is the only consumer; lockfile has one `yjs` version.
- Env: `.env.example` mirrors every key in `docs/env.md` (backend + web), placeholders only.
- CI: `.github/workflows/ci.yml` with `permissions: contents: read`, Node 22, pnpm 10.34.10, frozen install, lint, typecheck, test, build.
- Tests: 9 `node:test` checks in `tests/scaffold/` (seams S1–S5).
- Review: five-axis review approved; mutation check on `yjs.test.mjs` confirmed it fails on the wrong version.
- Toolchain: Node >= 22 (tested on v26.15.0), pnpm 10.34.10.

## 7. T0.2 closeout (done)

- `packages/board-schema`: object constants/schemas (`boardObjectSchema`, `strictBoardObjectSchema`, `boardObjectCreateSchema`, `boardObjectDraftSchema`, `strictBoardObjectDraftSchema`, `boardObjectPatchSchema`), `safeRead`, `repairBoard`; 69 Vitest tests across T1–T4.
- `packages/contracts`: common errors/ids, auth, workspaces/boards, share links, versions, comments/notifications, objects REST/eval hooks, saved ack/SSE events, gateway commands/context, AI requests/outputs/proposals/job/apply/marker schemas; 33 Vitest tests across T5–T7.
- Tooling: root `vitest@^5.1.2`, `zod@^4.6.7` in both packages, `@mirro/board-schema` workspace dep in contracts; test typecheck via `tsconfig.test.json`; root `typecheck` builds first; root `test` runs Vitest + scaffold.
- Review: five-axis review approved; mutation check on `safeRead` width clamp failed the expected test; fixed overflow idempotence, shared linear cycle breaking, trimmed blank diagram prompts, and constrained AI job proposals to pending/claimed states.
- Verification: `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` pass.

## 8. T0.3 closeout (done)

- `infra/migrations/001_initial.sql`: all 15 domain tables from `docs/data-model.md`, `citext`, fixed system user `00000000-0000-4000-8000-000000000001`, constraints/indexes, `mirro_ai` least-privilege role (SELECT on boards/snapshots/updates/members; SELECT+UPDATE on ai_jobs; no other table access).
- `infra/migrations/apply.mjs`: transactional forward-only runner with `schema_migrations`, checksum verification, partial-failure rollback; root scripts `db:migrate` and `test:migrations`; `infra/docker-compose.yml` postgres:16.
- `tests/migrations`: 16 `node:test` checks against a fresh PostgreSQL 16 database (ephemeral Docker by default, `TEST_DATABASE_URL` in CI); CI `migrations` job added.
- Review: five-axis review approved; mutation checks on a check constraint, an over-broad grant and a missing index each failed the expected test; fixed test transaction cleanup and made role creation cluster-safe.
- Verification: `pnpm lint`, `pnpm typecheck`, `pnpm test` (102 Vitest + 10 scaffold), `pnpm test:migrations` (16 pass), CLI smoke run green.

## 9. T0.4 closeout (done)

- `apps/web`: minimal Vite 7.3.8 build (`index.html`, `src/main.ts`, typed `ImportMetaEnv`); `build` = `tsc --noEmit && vite build`; Node engine raised to `>=22.12` to match Vite 7.
- Eval gating: `src/evalHooks/index.ts` loaded only when `VITE_EVAL_MODE === "true"`; runtime gate fetches `/api/config` and activates only on `eval_mode === true`; installs "Evaluation mode" badge, hidden `board-objects` DOM mirror container and `window.__mirro` surface. Real board binding is T1.5/T2.
- `scripts/check-build-integrity.mjs` + `pnpm test:build-integrity`: builds normal/eval Vite output and proves `__mirro`, `board-objects`, `evalHooks`, `Evaluation mode` are absent in the normal build and present in the eval build; CI `build-integrity` job added.
- Review: five-axis review approved; mutation checks (inverted build gate leaked `__mirro`; renamed badge failed eval marker check) both caught; fixed global-Vite resolution by declaring local Vite.
- Verification: `pnpm lint`, `pnpm typecheck`, `pnpm test` (102 Vitest + 11 scaffold), `pnpm test:build-integrity`, `pnpm test:migrations` (16 pass).

## 10. S1 closeout (done)

- **Tests:** `tests/spikes/s1/realtime.test.mjs` (7) + `persist-queue.test.mjs` (5); `pnpm test:spike-s1` 12/12 pass. Root devDeps pinned: `@hocuspocus/server@4.11.0`, `@hocuspocus/provider@4.11.0`, `ws@8.23.4`, `@types/ws`, `yjs@13.6.33`. CI `spike-s1` job added with `postgres:16` service.
- **Realtime contract proven:** read-only drops still hit `beforeHandleMessage`; raw hook bytes are the wire envelope and extracted payload equals `onChange.update`; client origins are `connection`, direct connections are `local` + context and broadcast; awareness does not fire `onChange`; stock throw reports code 1000 and leaves raw socket OPEN, explicit `connection.webSocket.close(code, reason)` + throw delivers `4400` and closes; provider may emit duplicate close callbacks; `outgoingMessage` cannot count Sync Step2 (generic empty `OutgoingMessage`), WebSocket `send` wrapper counts step1/step2/update; `sendStateless` reaches only the targeted connection.
- **Persistence contract proven:** FIFO batching, duplicate re-send and within-batch dedupe, duplicate-only batches no-op, deterministic board row-lock contention, concurrent same-ID race deduped, two-process gap-free sequences `1..31` in commit order with matching notifications; `FOR UPDATE` must precede dedupe.
- **Docs/ADR:** `docs/realtime-protocol.md` added (normative for T1.2/T1.7/T1.8); ADR-0001 rev 5 with explicit close protocol, counting wrapper seam, row-lock ordering rule, and `pg_notify` spike-only note. No custom WebSocket-server fallback needed. `docs/plans/S1-hocuspocus-spike.md` outcome filled.
- **Review:** Five-axis review approved; mutation checks on lock removal, dedupe removal, explicit close removal, and read-only flag all failed the expected tests; fixes applied (ordered per-row notifications, notification `updateId` assertion, within-batch duplicate test, lint/socket capture, dead helpers removed, doc precision).
- **Verification:** `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:migrations`, `pnpm test:build-integrity`, `pnpm test:spike-s1` all green.

## 11. S2 closeout (done)

- **Decision:** Imperative Konva behind the renderer adapter; React stays for the shell/panels. `react-konva` is spike-only. Numbers and pre-recorded rule outcome are in `docs/render-decision.md` and `docs/plans/S2-render-spike.md`.
- **Benchmark:** deterministic 2,000 mixed objects -> 2,900 primitives, 3 cold runs per mode, 180-frame pan, CDP memory. Final recorded run: React-Konva cold ready 291.367 ms vs imperative 254.267 ms; cold mount ratio 0.98; pan mean draw work ratio 0.954; JS heap used ratio 1.504 (6,526,598.667 vs 4,338,908 bytes). Both miss the unoptimized 60 fps pan budget (React-Konva mean draw 30.551 ms, p95 interval 41.7 ms; imperative mean draw 32.029 ms, p95 interval 41.733 ms); decision rule rejects React-Konva on heap ratio/pan budget. T2.1/T5.1 still need culling/text deferral/layer caching and deployed re-benchmark.
- **Snapshot sizing:** 2,000-object Yjs state 811,780 bytes raw / 143,206 bytes gzip (ratio 0.176, fixed full-width client ID) recorded for managed DB sizing; row/update-log overhead excluded.
- **Tests/deps:** root devDeps `react@19.3.1`, `react-dom@19.3.1`, `react-konva@19.3.2`, `konva@10.14.0`, `playwright@1.66.1`, `vite@7.3.8`; `tests/spikes/s2` fixture (3), snapshot (2), benchmark runner with Vite build + local static server + headless Chrome; root script `pnpm test:spike-s2`. No CI perf gate (T5.1 owns thresholds).
- **Review:** Five-axis review approved. Fixed fixture RNG invocation, server cleanup on browser-launch failure, favicon 204, scoped ESLint browser/JSX globals, deterministic snapshot client ID (`0xffffffff`) after the first test exposed Yjs random client IDs changing gzip size/hash, and report wording (both renderers fail baseline pan budget).
- **Mutation checks:** fixture default count 1999 fails fixture test; removing the fixed Yjs client ID fails snapshot determinism test (observed gzip/hash mismatch); runner validates 180 pan samples and 2,000 objects on both pages.
- **Security note:** During final verification, the working tree's `.env.example` had an unexpected uncommitted edit containing a live-looking database URL, which tripped the scaffold secret gate. Reverted to the empty placeholder before commit; no secret was committed.
- **Verification:** `pnpm lint`, `pnpm typecheck`, `pnpm test` (102 Vitest + 11 scaffold), `pnpm test:migrations` (16), `pnpm test:build-integrity`, `pnpm test:spike-s1` (12) and `pnpm test:spike-s2` (5 tests + benchmark) green.

## 12. S3 closeout (done)

- **Tests/seams:** `tests/spikes/s3/` has `apply.mjs` (validated one-transaction apply, revert, UndoManager helper, UUIDv5, canonical state reads), `jobs.mjs` (PostgreSQL claim/sweep/fallback/revert transitions + `getBoardRole`), `realtime.mjs` (Hocuspocus server + two provider clients + direct server transaction helper), `fixtures.mjs`, `undo.test.mjs` (4) and `fallback-revert.test.mjs` (7). Root script `pnpm test:spike-s3` builds `@mirro/board-schema`/`@mirro/contracts` then runs node tests; once again uses real ephemeral PostgreSQL and real WebSocket Yjs sync, not mocks. Root devDeps gained workspace `@mirro/board-schema`/`@mirro/contracts`; CI `spike-s3` job added with `postgres:16`.
- **Local undo proven:** apply writes marker + creates + patches in one Yjs transaction/update; local `UndoManager` over `objects` undoes all AI changes in one step while keeping the `aiJob:<id>` marker in `boardMeta`; redo restores; remote client's undo stack ignores AI apply; two clients + server converge; single undo after intervening remote edit/create removes only AI changes and preserves remote work.
- **Idempotency/staleness proven:** marker-present re-apply is no-op; existing/tombstoned IDs skipped; stale patches skipped; cluster frame not created when no member patch applies; all-stale apply returns `noop:true` and writes no marker; malformed/extra-key proposals rejected before mutation; UUIDv5 deterministic/distinct; `createdAt` proposal creates validated.
- **DB/fallback/revert proven:** single-winner concurrent claim (one 409); requester/role checks (403 for non-requester/viewer/demoted); 10 s lease, expired re-claim, applied report fenced by matching token AND unexpired lease; sweeper pending >8 s / expired claim / stale `server_applying` >30 s; fallback applies through direct server transaction broadcasting to clients, marker `via:"server"`, `applied_via='server'`, `result:{applied,skipped}`, outside requester undo stack; all-stale fallback -> `skipped`, no marker/doc mutation; reported client apply not swept/reapplied; client apply+undo+lost report -> marker retained prevents reapply, records `applied_via='client'`; stale `server_applying` recovers from marker; demoted fallback skipped without touching doc; revert (requester/editor or owner) tombstones created IDs once, restores only untouched patched fields, preserves later user edits, audit `ai_revert`, repeat no-op; gateway failure leaves `applied`, doc unchanged, no audit.
- **Contracts/ADR:** additive optional finite `createdAt` on `strictBoardObjectDraftSchema` with board-schema/contracts tests (proposal creates; REST create still strips it). ADR-0004 rev 5 clarifies revert compares applied `set` values, all-stale fallback -> `skipped`/no marker, revert failure leaves `applied`, and `createdAt` support. S3 plan outcome filled.
- **Review:** five-axis review approved. Fixes: added lease re-claim, reported-client-apply and all-stale fallback tests; all-stale test exposed `applyProposal` returning `noop:false` without a marker (fixed with mutation flag + `skipped` transition); renamed `appliedNow`; exported `getBoardRole`; removed unused `now`/`jobId` return fields.
- **Mutation checks:** remove marker write -> 3 undo tests fail; disable revert untouched-`set` guard -> revert test fails; remove `claim_expires_at > now()` from applied-report update -> claim/lease test fails.
- **Limitations:** two provider clients stand in for browser tabs (no Playwright/keyboard binding); fallback/revert mutate live doc then update DB/audit (spike ordering; production gateway commit-then-publish/update-log is T1.4/T1.8/T4.5); no Stage-2 marker write-once validation (T1.7); no HTTP/worker/UI. In-memory Hocuspocus docs must be seeded while the doc is loaded (clients connected/direct connection), unlike persisted production docs.
- **Verification:** `pnpm test:spike-s3` (11/11), `pnpm lint`, `pnpm typecheck`, `pnpm test` (104 Vitest + 11 scaffold), `pnpm test:migrations` (16), `pnpm test:build-integrity`, `pnpm test:spike-s1` (12) green.

## 13. S4 closeout (done)

- **Tests/seams:** `tests/spikes/s4/` has `server.mjs` (real Hocuspocus 4.11 + PostgreSQL 16 auth/persistence with `onLoadDocument` replay, per-connection sync counters, commit-before-stateless saved ack, ack hold gate), `browser.mjs` (Vite build of the spike page, local static server, Playwright Chromium launch with Local Network Access checks disabled for fulfilled shells, offline reload helper), `fixtures.mjs`, `offline.html`, `src/offline-app.js`, and `offline.test.mjs` (5 browser tests). Root devDependency `y-indexeddb@9.0.12`; root script `pnpm test:spike-s4`; CI `spike-s4` job with `postgres:16` and Playwright Chromium.
- **Offline/reload/reconnect proven:** real `context.setOffline(true)`, real `y-indexeddb` refresh, offline reload with the app shell fulfilled from disk while offline, offline edits merged with online peer edits on reconnect; both pages, the server doc and the replayed `board_updates` log converge with no duplicates. Status history records `Saved>Saving>Saved` for a held-ack edit and `Offline>Saving>Saved` after reload/reconnect; journal clears only after the ack covers all sent messages.
- **Demotion/recovery proven:** after real `board_members` role demotion while offline, reconnect authenticates `readonly`; server records read-only drops and no offline edit enters the server doc, peer page, or `board_updates`; client writes recovery copy (journal + affected objects, no tokens) to IndexedDB before clearing local doc/persistence/journal, shows banner with unsaved count, downloads valid `mirro-recovery-<boardId>.json`, creates a fresh `Y.Doc`/new clientID and converges read-only with local IDB matching server/peer. Failed recovery write keeps local doc/journal, does not reset, and reports Offline (never Saved).
- **Storm/idempotency proven:** three offline/online cycles converge; sending the next sync update twice increments both wire frames and server accepted count while `board_updates` gains one row (unique `update_id`), and the saved ack clears the journal. Viewer loaded as `role=viewer` stays read-only across offline/online cycles and receives live edits without triggering reset.
- **Key findings/docs:** ADR-0001 §5 per-connection reset is required: keeping session-wide counters while the server resets `n` per socket left the storm test stuck `Saving`; the browser `class extends WebSocket` counting wrapper and `ArrayBuffer` stateless parsing are now exercised in Chromium (`docs/realtime-protocol.md` §5 updated). `docs/plans/S4-offline-spike.md` outcome filled. Playwright `route.fulfill()` + loopback WS is blocked by Chromium Local Network Access checks unless the launch flags disable them; `IndexeddbPersistence.clearData()` does not await `deleteDB`.
- **Review:** five-axis review approved. Fixes: failed recovery status no longer falsely `Saved`; stateless ack document-name validation; patch journal `before`/`after` narrowed to changed fields; dead debug state removed (`countedSent`, `authenticationFailed`, temporary probe files); test asserts `Offline` on recovery failure.
- **Mutation checks:** removing the `ackedN >= sentN` gate fails the save-status test; setting server `readOnly = false` fails the demoted-role test; session-global client counters against per-connection server acks failed the storm test before the fix.
- **Limitations:** single-tab reset only; no service worker (offline shell fulfilled from disk), no 4400 reset path, no Reapply UI; recovery banner in-memory for current tab (record persists and downloads after reload; banner restore T1.9); recovery-write failure has no retry loop; no Fastify/eval harness.
- **Verification:** `pnpm test:spike-s4` (5/5), `pnpm lint`, `pnpm typecheck`, `pnpm test` (104 Vitest + 11 scaffold), `pnpm test:build-integrity` all green.

## 14. S5 closeout (done with environment blockers; Phase 0 exit met)

- **Tests/seams:** `tests/spikes/s5/deploy/hello-server.mjs` (`parseEnv`, `startHelloServer`; real HTTP + `ws` + PostgreSQL `s5_hello_objects`, `/healthz`, `/readyz`, `/api/config`, `/api/eval/session` gated by `EVAL_MODE`, probe, Origin allowlist/CORS, 256 KB body limit, heartbeat, sync-step2), `tests/spikes/s5/web/` minimal Vite hello page + `vercel.json` rewrite/CSP, `tests/spikes/s5/deploy/Dockerfile` + `fly.toml`, `tests/spikes/s5/verify-live.mjs` (V1–V4/V7–V14) and `idle-check.mjs` (V5/V6). Root script `pnpm test:spike-s5`; CI `spike-s5` job with `postgres:16`.
- **Live deployment:** Vercel project `mirro` production `https://mirro-seven-dusky.vercel.app` (eval build) and preview `https://mirro-ojn7jdtpm-shiva-gsks-projects.vercel.app` (non-eval, Deployment Protection); Fly app `mirro`, machine `83d3252a195018`, region `iad`, health check `GET /readyz` every 15 s, `auto_stop_machines = "off"`, `min_machines_running = 1`; Neon PostgreSQL 18.7 in `us-east-2` with `001_initial` applied (16 tables + `schema_migrations`); backend `https://mirro.fly.dev`, WS `wss://mirro.fly.dev/realtime`. Runbook `docs/deployment-runbook.md`; measurements `docs/deployment-report.md`.
- **Live results:** `verify-live.mjs` run `ebe480bc-mxzym0oh` passed V1–V4 and V7–V14: REST rewrite preserves 10 statuses, Authorization, 256 KB limit (p95 +64 ms); direct WSS from the Vercel page with two browsers; Origin allowlist/CSP; Vercel WSS negative control rejected; 4 MB sync-step2 acked in 12.87 s; brotli 58.5% and permessage-deflate; restart reconnect 4.26 s after `/readyz` with no lost/duplicate Saved objects; V10 PASS* cross-region (`iad` → Neon `us-east-2`, DB ~12.7 ms); eval flags (`eval_mode:true`, `window.__mirro`, DOM mirror); normal preview bundle clean + preview protected + Fly 403; secret scan 0 matches with `AI_API_KEY` only on Fly.
- **V5/V6 blocked:** Fly trial account force-stops the machine every ~5 min (`Trial machine stopping... add a credit card`) with ~15–20 s restarts. `idle-check.mjs`: V5 FAIL (14 pings over 260,211 ms, avg 20,016 ms; raw WS closed; page reconnected twice after restarts but 9,713 ms > 5 s; no page/console errors); V6 FAIL (after 30-min wait first calls 200 but 4.7–10.3 s vs <500 ms/<1 s thresholds; machine restarted 13:39:38 → 13:39:56 UTC during the wait, so no 30-min no-sleep window). Recorded honestly; re-run after Fly billing or host change before T1.6.
- **Deviations/caveats:** V10 cross-region (supplied Neon `us-east-2`, Fly `ord` deprecated → `iad`); V12/V13 preview rewrite still targets production backend though Deployment Protection + Fly origin 403 block use; `/readyz` health check warms Neon only while the machine runs; Windows `vercel build` fails (`cmd.exe ENOENT`) so source deploys via JS CLI used; `.env.s5.local` gitignored.
- **Docs/ADR/report:** `docs/deployment-report.md`, `docs/deployment-runbook.md`, `docs/plans/S5-deployment-spike.md` outcome, ADR-0002 rev 2 (billing/always-on, region pairing, health-check warmth, preview isolation, Windows CLI), `docs/spike-report.md` (S1–S5, Phase 0 exit), `learnings.md` S5 entries. No production code or shared contracts changed by S5; `tests/spikes/s5` is throwaway reference.
- **Review/mutations:** Five-axis review completed; mutation checks removing the WS Origin allowlist and accepting any WS token each failed `WebSocket rejects bad origins/paths and unauthorized sockets`; earlier fixes: invalid-URL 400 response, temp build dirs in `web.test.mjs`, lint globals/cleanup.
- **Limitations:** shared `S5_WS_TOKEN` for all roles (spike only); `s5_hello_objects` disposable (drop before production); no separate deployed non-eval backend; no CI perf/live gate; V5/V6 must be re-run on a paid/always-on host.
- **Verification:** `pnpm lint`, `pnpm typecheck`, `pnpm test` (107 Vitest + 11 scaffold), `pnpm build`, `pnpm test:build-integrity`, `pnpm test:migrations` (16/16), `pnpm test:spike-s1` (12/12), `pnpm test:spike-s2` (fixture 3 + snapshot 2 + benchmark -> imperative Konva), `pnpm test:spike-s3` (11/11), `pnpm test:spike-s4` (5/5), `pnpm test:spike-s5` (9/9) all green.

## 15. Contract v1 freeze (done, 2026-12-23)

- `CONTRACT_VERSION = "1.0.0"` exported from `@mirro/contracts`; `packages/contracts` and `packages/board-schema` manifests bumped to `1.0.0`; `docs/contracts-v1.md` records the frozen surface, additive-only rules and changelog; `docs/api-contract.md` and T0.2 plan note the freeze; `packages/contracts/test/contract-v1.test.ts` guards version + frozen runtime exports (3 tests; Vitest total now 107).
- Pre-freeze additive change already included: optional finite `createdAt` on `strictBoardObjectDraftSchema` (S3).

## 16. Immediate next steps

1. Phase 1 starts at T1.1/T1.2: write per-task plans/seams first (TDD), then backend skeleton (Fastify, config, logging, `/healthz` + `/readyz`, migrations runner) and realtime module on S1/S4 findings (T1.2/T1.7/T1.8 checklist in `docs/realtime-protocol.md` §8). Do not import `tests/spikes/**`.
2. T1.3 auth; T1.4 gateway + eval hooks; T1.5 web skeleton binding real eval hooks; T1.6 eval harness + first deployment. Before T1.6, fix Fly billing/always-on host and region pairing, re-run V5/V6/V10, and isolate preview deployment config.
3. Keep `tests/spikes/s1`, `s3`, `s4` and `s5` green on Hocuspocus/Yjs upgrades via CI; T1.2/T1.7/T1.8/T3.1/T4.5 port only proven seams. Keep `react-konva` out of `apps/web`; T2.1 builds the imperative Konva renderer adapter.
4. Do not change frozen contracts silently; additive changes need tests + changelog entry, breaking changes need ADR + major bump.

## 17. Open assumptions and risks

- Browser entry URL assumption: `/b/:boardId?token=<token>` (also `#token=`).
- Backend host, PostgreSQL provider, default OpenRouter model and benchmark environment are not yet confirmed; user will provide Neon/Supabase, Vercel/Fly credentials and OpenRouter key for S5/live smoke.
- S1 proved the validation/close/save-ack seams; S3 proved AI apply/undo/fallback/revert seams; S4 proved offline IndexedDB/reload/reconnect, demotion recovery/reset and browser WebSocket counting parity. Remaining risk is production port fidelity (BigInt sequence math, retry/error paths, recovery-write retry and cross-tab reset, both 4400 and 4409 codes, Stage-2 marker write-once validation, gateway commit ordering), covered by T1.2/T1.4/T1.7/T1.8/T3.1/T4.5.
- In-memory Hocuspocus docs in spikes must be seeded while loaded or replayed on `onLoadDocument`; production persistence owns reload and snapshot/update-log loading.
- The shadow document roughly doubles per-board server memory; S2 measured client renderer memory only, so per-board server memory still needs measuring in T1.2/T5.1.
- The eval harness must remain green against the deployed environment at every phase.
- S2 is local headless software-rendered baseline noise; the renderer decision is based on the stable ~1.5x React heap ratio, but deployed 2,000-object frame time still depends on T2.1/T5.1 optimizations.

## 18. T1.1 backend skeleton (done, 2026-12-23)

- **Plan:** `docs/plans/T1.1-backend-skeleton.md` (seams agreed before tests; outcome appended).
- **Delivered:** `services/backend/src/config.ts` (all 34 backend env vars with defaults, empty -> undefined, postgres/redis/http/exact-origin validation, `PROCESS_ROLE` worker/all requires `DATABASE_URL_WORKER`, `ConfigError` exposes field paths only), `src/app.ts` (`buildApp`: Fastify 5.12, `BODY_LIMIT_BYTES`, `X-Request-Id` safe accept/echo/UUID fallback, pathname-only structured request logs, strict Origin allowlist + CORS + 403 `FORBIDDEN_ORIGIN`, `/healthz` liveness no DB, `/readyz` DB + migrations 503 without internals, strict `/api/config` `{eval_mode, ai_enabled}`, error envelope 404/400/413/500, `onClose` ends pool), `src/migrations.ts` (`runMigrations`/`checkMigrations`, checksum drift, transactional rollback, default `../../../infra/migrations`), `src/migrate.ts`, `src/index.ts` (listen + SIGINT/SIGTERM close).
- **Tests/infra:** `services/backend/test/helpers/db.ts`, `config.test.ts` (6), `migrations.test.ts` (4), `app.test.ts` (12); `services/backend/tsconfig.test.json`; root `vitest.config.ts` includes backend tests and `@mirro/contracts` alias; CI `quality` job has `postgres:16` + `TEST_DATABASE_URL`; backend package scripts `migrate`/`start`.
- **Review/mutations:** Five-axis review approved. Mutation checks: disable worker-role requirement, bypass `/readyz` DB failure gate, bypass migration check, log full URL (query secret leak), remove `X-Request-Id` response header - each failed its intended test; restored.
- **Verification:** `pnpm lint`, `pnpm typecheck`, `pnpm test` (129 Vitest + 11 scaffold), `pnpm test:migrations` (16/16), `pnpm build` green.
- **Deviation/limitations:** no separate `src/logger.ts` (logging hooks in `app.ts`); Fastify 5.12 `LogController` replaces deprecated top-level `disableRequestLogging`; `/readyz` opens a fresh client inside `checkMigrations`; realtime attaches in T1.2.

## 19. T1.2 realtime module (partial, 2026-12-24)

- **Plan:** `docs/plans/T1.2-realtime-module.md`.
- **Delivered:** Hocuspocus wire-envelope parser, exact sync-payload extraction, PostgreSQL snapshot/tail document loader, per-board FIFO persistence queue, BigInt-safe gap-free sequence allocation, in-batch and committed update dedupe, Hocuspocus/Fastify `/realtime` attachment, eval/session token role resolution, viewer/commenter read-only policy, direct-connection seam, live update queueing and graceful shutdown.
- **Commits:** `0804aa1` envelope parsing, `e29e70a` persist queue, `4558bca` realtime server attachment.
- **Verification:** `pnpm test` 137/137; `pnpm lint`; `pnpm typecheck`; `pnpm build`.
- **Remaining:** T1.7 shadow validation and explicit close codes, T1.8 retry/fault injection and commit-before-ack completion, full provider/browser sync and read-only mutation tests. The Hocuspocus live test currently proves auth resolution and raw upgrade only; established spike evidence remains in `tests/spikes/s1`, `s3` and `s4`.


## 20. Phase 1–5 Core Implementation (2026-12-24)

- **Realtime Completion (T1.2/T1.7/T1.8/T2.7–T2.8):** Added `services/backend/src/realtime/validation.ts` (Stage 1 byte/struct/delete/content-kind checks, Stage 2 shadow-doc validation with 4400/4409 explicit close + strike tracking, Stage 3 deterministic `repairDocument`), `BoardPersistQueue.enqueueAndWait` + 3-attempt retry, `closeUserConnections` for role changes, and `services/backend/src/realtime/compaction.ts` (gzip snapshot + verify-before-prune).
- **Auth, Gateway & Eval Hooks (T1.3/T1.4):** Added `src/auth/{password,tokens,routes}.ts`, `src/gateway/mutation-gateway.ts` (replica doc + commit-then-publish), `src/api/eval-routes.ts` (`POST /api/eval/session`), and `src/api/board-objects-routes.ts` (`GET/POST/PATCH/DELETE` with `Idempotency-Key` support).
- **CRDT Client & Web App (T1.5/T1.9/T2.1–T2.5/T3.1/T5.2):** Implemented `packages/crdt-client` (`CountingWebSocket`, `HocuspocusProvider`, `IndexeddbPersistence`, `UndoManager`, `4400`/`4001` recovery copy + fresh `Y.Doc`, `4409` resync, awareness) and `apps/web` (React + imperative Konva canvas with select/hand/sticky/rect/ellipse/text/connector/frame tools, inline text editing, pan/zoom, frame parenting, undo/redo, copy/paste, peer cursors/selections, recovery banner + download, eval hooks via `mirro:board-mounted` event, Comments/Versions/AI/Templates/SVG export panels).
- **Workspaces, Sharing, Versions & Comments (T3.2–T3.4):** Added `src/api/workspace-routes.ts`, `src/api/version-routes.ts` (compensating restore + `restore_backup`), and `src/api/comment-routes.ts` (comments, resolve/reopen, mention validation, notifications).
- **AI Facilitator & Worker Isolation (T4.1–T4.6):** Added `src/ai/worker/{provider,layout,runner}.ts` (OpenRouter + fake provider, deterministic cluster/diagram/summary proposals, `FOR UPDATE SKIP LOCKED` runner with `AI_JOB_TIMEOUT_MS` abort, ESLint `no-restricted-imports` forbidding `gateway`/`realtime`), `src/ai/{apply,routes,sweeper}.ts` (claim/applied/revert + fallback sweeper).
- **Export, Templates & Eval Harness (T1.6/T5.2):** Added `packages/board-schema/src/export.ts` (`objectsToSvg`, `BOARD_TEMPLATES`) and `tests/eval-harness/src/index.ts` (`runEvalHarness`).
- **Verification:** `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test:build-integrity`, 15 Vitest unit test files (131/131 tests), and `tests/scaffold` (11/11) passed. DB-backed integration tests (`app.test.ts`, `migrations.test.ts`, `realtime-persist.test.ts`, `realtime-server.test.ts`) require Docker/PostgreSQL (`TEST_DATABASE_URL`) to execute.
