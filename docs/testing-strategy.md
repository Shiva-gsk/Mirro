# Mirro — Testing and Acceptance Strategy (v4)

## 1. Philosophy
Test through the same public interfaces the grader uses. Unit tests cover pure logic; only integration/E2E tests prove collaboration, persistence, offline recovery and permissions. Every feature ships with: unit tests, integration test, negative/permission tests, and an E2E path where user-visible.

## 2. Environments
- **Local:** Docker Compose (backend + Postgres), web via Vite.
- **CI (GitHub Actions):** Postgres service; apply migrations from empty; lint, typecheck, unit, integration; Playwright smoke (2 browsers) on every PR; concurrency suite (6 browsers) and perf on main.
- **Evaluation:** deployed Vercel + backend with `EVAL_MODE=true` / `VITE_EVAL_MODE=true`. `tests/eval-harness` runs against any base URL via env (`BASE_URL`, `REALTIME_URL`) and is run against the deployment at the end of every phase.

## 3. `tests/eval-harness` (build in Phase 1, grows each phase)
A standalone package that behaves like the grader:
1. `POST /api/eval/session`, assert shape and four tokens.
2. Concurrent REST: 4 roles × N parallel POST/PATCH/GET; assert role matrix, no 429/5xx, final GET contains every created ID exactly once.
3. Open 6 Playwright contexts on `/b/:id?token=...`; use `window.__mirro` and the DOM mirror to create/move/edit; assert every browser sees every object; compare with REST GET.
4. REST writes while browsers are open: assert browsers update without reload.
5. Offline/reconnect, restore, AI, and performance scenarios added as they land.
Output is a pass/fail report plus timings; keep the latest report in `docs/eval-report.md`.

## 4. Evaluation hook contract tests
1. Session returns `board_id` + four tokens (exact keys).
2. All roles can GET; owner/editor can POST and PATCH; commenter/viewer get 403.
3. No token/invalid token -> 401; token for another board -> 403; unknown board -> 404; unknown object PATCH -> 404.
4. Defaults: POST with only `type` works; connector with negative `w/h` works.
5. Invalid type, NaN/out-of-range coordinates, oversize text -> 400. Unknown fields stripped.
6. Browser-created objects appear in GET; REST-created objects appear in open browsers.
7. `EVAL_MODE=false` -> eval routes 404.
8. Many concurrent users: no 429, no lost writes.

## 5. Realtime tests
- **Concurrent creation:** 6 browser clients, each creating 100+ objects; assert all IDs in REST GET and in every browser; no duplicates.
- **Concurrent patching:** different fields converge with both changes; same field converges to one identical value on all replicas.
- **Read-only enforcement:** a viewer/commenter WebSocket that sends a raw update changes nothing (live doc and shadow).
- **Presence:** cursor + name visible; cursor movement creates no `board_updates` rows; disconnect clears presence; cursor rate limiting.
- **Role change:** downgrade a connected editor -> connection closes -> reconnect read-only -> writes ignored.
- **Yjs assumptions:** one test per fact F1–F6 (ADR-0001 §0), run on every `yjs` upgrade.
- **Raw-update validation (ADR-0001 §2):** unit tests per rule, each for a first write **and an overwrite** of an existing key; an ordinary drag, resize and text edit pass; a property/fuzz suite asserts nothing invalid reaches the live doc or peers; an update with missing dependencies -> 4409, nothing applied; a rejected update -> 4400 and nothing later from that doc applies.
- **Limits:** paste or offline-merge 2,000 objects and confirm it is accepted.
- **Normalization:** concurrent cycle, dangling connector and overflow converge identically on all replicas.
- **Save acknowledgement:** Saved appears only after commit, including for delete-only changes (undo of a create) with persistence stalled; a dropped ack shows Saving until the next; reconnect re-sends unsaved edits.
- **Recovery:** five unsaved edits plus one rejected -> all six listed in the recovery copy before local data is deleted.

## 6. Offline and reconnect
1. Browser A offline (Playwright `context.setOffline(true)`).
2. B creates/edits objects. A edits existing and new objects offline, then reloads while offline (IndexedDB restores).
3. A reconnects; all clients and REST converge with both sets of edits.
4. Repeat with A demoted while offline: A's local edits are discarded, not merged; A's UI shows the banner.
5. Reconnect storm (A/B toggling) and duplicate update submission are idempotent.
6. Save status transitions: Saved -> Saving -> Offline -> Saved.

## 7. Persistence and history
- Write updates, kill backend, restart, state intact.
- Kill during flush window: client re-sends unsaved edits after reconnect; nothing shown as "Saved" is lost.
- Gateway write never acknowledged or broadcast if the DB commit fails (inject failure).
- Compaction during concurrent writes; snapshot + tail equals live state (same state vector and canonical objects; do not compare encoded bytes across documents).
- A snapshot that fails verification prunes nothing.
- Version create/list/preview/restore while clients are connected; restore is a new update; pre-restore backup version exists; restore can itself be undone via the backup.
- Delete-then-restore keeps IDs; deleted objects never reappear from stale patches.
- **Ordering (ADR-0001 §4):** fail a gateway commit while a second client edits the same field -> 503, the second client's value survives, peers never see the failed value, and the next gateway write converges on all replicas; lose the connection during `COMMIT` -> no divergence after recovery; re-send an already committed update -> batch succeeds, no gap; sequences are gap-free in commit order with two writers hitting one board (run against two backend processes in S1/CI; production remains single-instance per ADR-0001); compaction under concurrent writes never misses a sequence; kill the backend between broadcast and commit -> reconnecting clients restore the update; peers' dependent edits resolve.
- **Retention and compression:** gzip round-trip equals the original state hash; pruning never deletes rows needed above the oldest retained snapshot; versions survive snapshot deletion; load time from a compressed snapshot measured; storage per board with 50 versions recorded.

## 8. Canvas tests
Create/select/move/resize/edit/delete all types; pan/zoom at large ± coordinates with correct screen<->world transforms; connectors follow objects and dangle on endpoint delete; frame parenting, unparenting, cycle repair; undo/redo with intervening remote edits; selection/presence never persisted.

## 9. AI tests
See `ai-spec.md` §8. Every feature: queued -> running -> succeeded/failed, validation, authorization recheck, durable apply, visible in a second browser, undo in one step, redo. Claim/fallback/idempotency races and worker isolation cases are listed in `ai-spec.md` §8.

## 10. Comments and notifications
Create board/object comments; reply; resolve/reopen; mention a member; reject non-member mention; notification created once despite retry; viewer cannot comment; commenter cannot edit objects; notification bell updates within 5 s.

## 11. Performance benchmark
Record environment (CPU, RAM, browser, network, backend region, DB region) before claiming results.
- Seed 2,000 objects (stickies, shapes, text, connectors, frames) with `pnpm seed:board2000`.
- Measure with Playwright: cold load to interactive canvas (`window.__mirro.getObjects().length === 2000` and first paint), warm load, frame time during scripted pan/zoom (CDP tracing), memory, API p50/p95, WebSocket update latency, persistence latency.
- Run the benchmark against an eval-enabled build/backend (the only build exposing `window.__mirro`) and record that condition plus hook/DOM-mirror overhead. The normal production bundle remains hook-free (`agents.md` invariant 13).
- Report **local** and **deployed** numbers separately. Target: deployed cold load < 2 s from a typical network. Do not claim compliance from unit tests.
- Budget checks run in CI on main with a generous threshold to catch regressions.

## 12. Observability checks
Counters exist and move: active connections, reconnects, accepted/rejected/repaired updates, flush latency, load duration, snapshot age, AI job states, permission denials. Logs carry request IDs and contain no tokens/board text.

## 13. Bonus tests (only if built)
- Two instances behind Redis: edits on each converge; Redis interruption heals via state-vector resync.
- Voice-to-sticky and AI critique: E2E on the deployed site.

## 14. Deployment and build-integrity tests
- Run `docs/deployment-verification.md` V1–V14 against the deployed Vercel + backend pair; save the results in `docs/deployment-report.md`.
- Build integrity (CI): build the web app with `VITE_EVAL_MODE=false` and `true`. In the false build, grep the output for `__mirro`, `board-objects`, `evalHooks` and the "Evaluation mode" badge string: none may be present. In the true build they must be present. Playwright confirms `window.__mirro` is undefined in the normal build and that `/api/eval/session` returns 404 when `EVAL_MODE` is off.
- A runtime-mismatch test: eval build against a backend with `EVAL_MODE=false` leaves hooks inactive.

## 15. Release checklist
- Fresh clone: `pnpm i && docker compose up` works; `.env.example` complete.
- Migrations from empty DB; `/healthz` and `/readyz` work.
- `EVAL_MODE` off by default; on in the evaluation deployment (backend and web).
- Eval harness green against the deployment.
- `docs/deployment-report.md` filled in (V1–V14 pass).
- Production bundle contains no evaluation hooks (CI check).
- Six-browser, offline, crash-recovery, restore, permission matrix, AI tests pass.
- Benchmark report recorded.
- README includes setup, architecture, env, test commands, deployed URLs, known limitations.
