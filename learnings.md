# Mirro — Learnings and Problem Log

Append-only scratchpad for problems, failed approaches and the solutions we actually used. Read this before working in a related area; add an entry instead of rewriting history.

## How to add an entry

```
### YYYY-MM-DD — <short title>
- **Area:** <module, doc, task ID>
- **Symptom / problem:** <what went wrong or what was unclear>
- **Root cause:** <why it happened>
- **Fix / solution:** <what we changed, with links to files or tests>
- **Evidence:** <command, test, commit or review result>
- **Follow-up:** <what to watch for next time, or "none">
```

Keep entries short. Do not include secrets, tokens or real board content.

## Entries

### 2026-12-22 — Cross-document contract drift
- **Area:** `docs/**`, ADR-0001/0004/0005
- **Symptom / problem:** The v4 docs contained several contradictions: DELETE returned both `204` and `404` for tombstoned objects; version retention said "all manual/pre-restore" but also capped at 100; `board_updates.origin` omitted `repair`; claim responses used both `claim_expires_at` and `lease_expires_at`.
- **Root cause:** The same rule was restated in multiple documents and the copies drifted during the v3 -> v4 rewrite.
- **Fix / solution:** Ran a full document audit, resolved the contradictions through a grilling round, then applied the accepted decisions in `docs/api-contract.md`, `docs/crdt-design.md`, `docs/data-model.md`, `docs/security.md`, `docs/testing-strategy.md`, `docs/ai-spec.md`, `docs/env.md`, ADR-0001 and ADR-0004.
- **Evidence:** Commits `dbb28fb` and `d128093`; `git diff --check` clean.
- **Follow-up:** When a rule appears in more than one document, name one authoritative source and make the others reference it.

### 2026-12-22 — Persisted values must have a schema home
- **Area:** ADR-0001 Stage 3, `data-model.md`, `ai-spec.md`
- **Symptom / problem:** Repair transactions were written with `origin="repair"` but the `board_updates.origin` enum did not allow it. AI results exposed `{applied, skipped}` but `ai_jobs` and the job API had nowhere to store or return it.
- **Root cause:** New v4 behavior was specified in prose without tracing every emitted value through the persistence and API contracts.
- **Fix / solution:** Added `repair` to `board_updates.origin`; added nullable `ai_jobs.result` and optional `result` in `GET /api/ai/jobs/{job_id}`.
- **Evidence:** `docs/data-model.md` §3/§5, `docs/api-contract.md` §8, `progress.md` §3.
- **Follow-up:** For every new field or enum value, check the write path, storage column and read path in the same review.

### 2026-12-22 — Test infrastructure must respect build-time gates
- **Area:** `docs/testing-strategy.md` §11, eval hooks
- **Symptom / problem:** The performance benchmark used `window.__mirro`, but that hook is intentionally absent from normal production builds.
- **Root cause:** The benchmark plan was written before the eval-hook build/runtime gates were finalized.
- **Fix / solution:** Benchmark against the eval-enabled build/backend and document that condition plus hook overhead; normal-build CI continues to prove the hooks are absent.
- **Evidence:** `docs/testing-strategy.md` §11 and §14; `agents.md` invariant 13.
- **Follow-up:** When a test depends on a test-only hook, state which build and runtime flags must be active.

### 2026-12-22 — Test-first seams need explicit agreement
- **Area:** Process, T0.1
- **Symptom / problem:** The repository is still docs-only, so there is no code seam to test yet. Writing scaffold tests without agreeing the seams risks testing configuration details instead of behavior.
- **Root cause:** Phase 0 starts with infrastructure, where the "public interface" is the workspace CLI and the contracts, not application code.
- **Fix / solution:** Planned T0.1 with explicit seams: workspace discovery, `.env.example` completeness, single-Yjs dependency graph and CI quality gates. Seams are recorded in `docs/plans/T0.1-monorepo-scaffold.md` and must be confirmed before the first test is written.
- **Evidence:** `docs/plans/T0.1-monorepo-scaffold.md`.
- **Follow-up:** Confirm the seams before implementation; then use one red -> green slice at a time.

### 2026-12-22 — pnpm was not installed; pwsh helper had to avoid `shell: true`
- **Area:** T0.1 scaffold, `tests/scaffold/helpers.mjs`, local toolchain
- **Symptom / problem:** `pnpm` was not on PATH and `corepack` was missing. After installing pnpm globally, `execFileSync("pnpm.cmd", ...)` failed on Windows with `EINVAL`, and adding `shell: true` produced `DEP0190` deprecation warnings.
- **Root cause:** Node 22+ refuses to spawn `.cmd` files directly for security, and `shell: true` with an args array is deprecated.
- **Fix / solution:** Installed `pnpm@10.34.10` globally. The test helper uses `process.env.npm_execpath` when invoked under pnpm, and otherwise runs `cmd.exe /d /s /c "pnpm <args>"` on Windows.
- **Evidence:** `pnpm test` passes with no deprecation warnings.
- **Follow-up:** Keep root `packageManager` and CI `pnpm/action-setup` version in sync at `10.34.10`; replace global install with `corepack` if available.

### 2026-12-22 — `rootDir`/`outDir` in shared tsconfig broke package typecheck
- **Area:** T0.1 scaffold, `tsconfig.base.json`
- **Symptom / problem:** `pnpm typecheck` failed with TS6059 because every package extending the base config resolved `rootDir` to the repo-root `src` folder.
- **Root cause:** `rootDir`/`outDir` in an extended config are resolved relative to the base config's directory.
- **Fix / solution:** Removed `rootDir` and `outDir` from `tsconfig.base.json`; each package tsconfig declares its own `rootDir: "src"` and `outDir: "dist"`.
- **Evidence:** `tests/scaffold/typescript.test.mjs` runs `pnpm typecheck`; all 6 packages pass.
- **Follow-up:** Any new workspace package needs its own `rootDir`/`outDir` in its tsconfig.

### 2026-12-22 — Negative lint test was too permissive
- **Area:** T0.1 scaffold, `tests/scaffold/lint.test.mjs`
- **Symptom / problem:** The test only asserted an error matching `/consistent-type-imports|error/i`, so any ESLint failure (e.g. a broken config) would pass it.
- **Root cause:** `assert.throws` matched the generic CLI error text instead of the rule id.
- **Fix / solution:** Caught the failure explicitly, required it to exist, and asserted the combined stdout/stderr contains `consistent-type-imports`.
- **Evidence:** Test passes against the workspace config; rule is enforced in `eslint.config.mjs`.
- **Follow-up:** Negative tests must match the specific diagnostic, not "any non-zero exit".

### 2026-12-22 — TS unit tests use Vitest; scaffold checks stay on `node:test`
- **Area:** T0.2 tooling, `vitest.config.ts`, root `package.json`
- **Symptom / problem:** Node's built-in test runner cannot execute TypeScript unit tests directly without a loader, while the T0.1 scaffold checks are already plain `.mjs` on `node:test`.
- **Root cause:** The repo has strict TS sources (`.js` import specifiers under NodeNext) and wants package tests under `packages/*/test/*.test.ts` without building first.
- **Fix / solution:** Added root `vitest@^5.1.2`, `vitest.config.ts` with a `@mirro/board-schema` source alias and include `packages/*/test/**/*.test.ts`; root `pnpm test` runs `vitest run` then the existing `node --test` scaffold suite. Package `typecheck` also checks tests through `tsconfig.test.json`.
- **Evidence:** 7 Vitest files / 102 tests pass; 9 scaffold checks still pass; `pnpm typecheck` runs `pnpm build` first so contracts resolves the board-schema `dist` types.
- **Follow-up:** Keep new TS unit tests under `packages/*/test/`; keep scaffold/infra tests on `node:test`.

### 2026-12-22 — `repairBoard` overflow was not idempotent
- **Area:** `packages/board-schema/src/repair.ts`, seam T4
- **Symptom / problem:** Overflow tombstoning ran after reference/cycle cleanup. A live child pointing at a frame that was then tombstoned kept its `parentId`/`sourceId`, so running `repairBoard` again produced new `parent_not_frame`/`dangling_reference` repairs.
- **Root cause:** Order of repair phases assumed the live set was final before overflow, but overflow changes which frames are live.
- **Fix / solution:** Run overflow tombstoning first, then compute live sets and clear dangling refs/cycles; extraction of shared linear `breakParentCycles` (`src/cycles.ts`) removed the duplicated cycle walk. Regression test: "keeps overflow results canonical and idempotent when dropped frames own children".
- **Evidence:** New repair test failed before the reorder and passes after; full suite green.
- **Follow-up:** Any repair phase that changes liveness must run before reference normalization; verify idempotence with `repairBoard(result.objects)`.

### 2026-12-22 — Zod 4 strict objects still accept explicit `undefined`
- **Area:** T0.2 contract tests, `packages/contracts`
- **Symptom / problem:** A pending test asserted that `{...draft, z: undefined}` should fail strict draft validation. It would pass because `z` is optional; Zod strict mode rejects unknown keys, not known optional keys set to `undefined`. Separately, `.omit()` on a schema with refinements throws in Zod 4.
- **Root cause:** Zod's strictness is about extra keys; optional fields allow `undefined`. Refined schemas cannot be cloned with `.omit()`/`.extend()` in v4 when refinements are present.
- **Fix / solution:** Changed the test to reject a genuinely invalid `z` (`"high"`). Proposal variants are built from a shared shape object with per-kind `strictObject` + `superRefine` instead of `.omit()` on refined schemas; `strictBoardObjectDraftSchema` is defined as its own strict schema for gateway/AI creates.
- **Evidence:** `packages/contracts/test/ai.test.ts` and `packages/board-schema/test/inputs.test.ts` pass; Zod probe confirmed strict/undefined behavior.
- **Follow-up:** Test schema boundaries with the actual Zod parse result, not assumptions about strictness; do not call `.omit()`/`.extend()` after adding refinements.

### 2026-12-22 — PostgreSQL roles are cluster-global while migrations are per-database
- **Area:** `infra/migrations/001_initial.sql`, `tests/migrations/helpers.mjs`, T0.3
- **Symptom / problem:** Re-running migration 001 against a second fresh test database failed with `role "mirro_ai" already exists`; roles live at cluster scope, not inside a database.
- **Root cause:** A plain `CREATE ROLE` in a per-database migration collides on shared clusters (local containers, CI and managed providers with pre-provisioned roles).
- **Fix / solution:** Create `mirro_ai` inside a `DO` block only when `pg_roles` has no such role; grants stay in the migration because objects and privileges are per-database. The role is created `LOGIN` without a password; deployment provisioning sets its password outside git.
- **Evidence:** `tests/migrations/migrations.test.mjs` runs against a freshly created database on the same container per invocation and passes repeatedly.
- **Follow-up:** Any future role creation in a migration must tolerate an existing cluster-global role; never reset a password from a committed migration.

### 2026-12-22 — Negative PostgreSQL assertions abort the transaction
- **Area:** `tests/migrations/helpers.mjs`, T0.3 test harness
- **Symptom / problem:** A failed statement inside a `node:test` transaction aborts it, so subsequent negative checks or cleanup queries fail with `current transaction is aborted`; leaving a failed test's pooled client open also poisoned later tests.
- **Root cause:** PostgreSQL transactions enter an error state after any statement error until rollback.
- **Fix / solution:** `queryFails()` wraps each expected failure in a `SAVEPOINT` and `ROLLBACK TO SAVEPOINT`; `mirro_ai` permission tests always roll back in `finally` before releasing the pool client.
- **Evidence:** 16/16 migration tests pass, and the privilege mutation (`GRANT SELECT ON users`) produced clean expected failures without cascading connection errors.
- **Follow-up:** Keep all negative SQL assertions behind savepoints; never release a client without ending its transaction.

### 2026-12-22 — Vite build gate needs a local Vite and an explicit build-time env
- **Area:** `apps/web`, `scripts/check-build-integrity.mjs`, T0.4
- **Symptom / problem:** The first build-integrity run invoked Vite 5.2.12 from the global npm prefix instead of a workspace dependency, and `VITE_EVAL_MODE` must be present on the build process for Vite's `import.meta.env` replacement to tree-shake the eval chunk.
- **Root cause:** No `vite` dependency was declared in `apps/web`, and Vite replaces `import.meta.env.VITE_*` statically from the build environment.
- **Fix / solution:** Added local `vite@^7.3.8` to `apps/web`, raised `engines.node` to `>=22.12`, typed `ImportMetaEnv` in `src/vite-env.d.ts`, and made the integrity script spawn each build with explicit `VITE_EVAL_MODE=false|true` + `NODE_ENV=production` and inspect only emitted output.
- **Evidence:** Normal build emits 1 JS file with no markers; eval build emits 2 JS files and all four markers. Inverting the gate leaked `__mirro` into the normal build and failed the script; renaming the badge failed the eval marker assertion.
- **Follow-up:** Never rely on a globally installed Vite; keep build flags explicit in every CI/deploy build command.

### 2026-12-22 — S2: React-Konva uses ~1.5x heap at 2,000 objects; unoptimized baseline misses 60 fps
- **Area:** S2 render spike, `tests/spikes/s2`, `docs/render-decision.md`
- **Symptom / problem:** React-Konva and imperative Konva had similar cold mount and pan draw work across runs (ratios 0.95–1.11 and 0.95–1.00, noisy), but React-Konva consistently used ~6.53 MB JS heap vs ~4.34 MB for imperative Konva (ratio ~1.50). Both hit ~30–35 ms mean draw work and ~41.7 ms p95 frame interval in the unoptimized 2,900-primitive text-heavy baseline.
- **Root cause:** React fiber/element overhead adds heap, while the baseline has no viewport culling, deferred text or cached layers. Headless software rendering makes absolute frame times and small (<5%) differences noisy.
- **Fix / solution:** Recorded the pre-measurement rule, measured mean/min/max over 3 cold runs with CDP GC memory, and selected imperative Konva behind the renderer adapter (React accepted only within 25% on heap, cold mount and pan work plus budget). Kept one shared `buildScene` descriptor tree and identical Stage/Layer/Group tree for fairness.
- **Evidence:** `pnpm test:spike-s2`; final run heap 6,526,598.667 vs 4,338,908 bytes (1.504x), mean draw 30.551 vs 32.029 ms; decision `imperative-konva`.
- **Follow-up:** T2.1 implements the imperative adapter with culling/text deferral; T5.1 adds the deployed benchmark, seed script and thresholds. Do not treat single-run mount/pan differences as meaningful; anchor decisions on the stable heap ratio and pre-recorded rule.

### 2026-12-22 — Yjs snapshot bytes/hash depend on the document client ID
- **Area:** S2 snapshot sizing, `tests/spikes/s2/snapshot-size.mjs`
- **Symptom / problem:** Measuring the same 2,000-object fixture twice produced different state hashes and a 1-byte gzip difference (143,204 vs 143,205); the determinism test failed.
- **Root cause:** `new Y.Doc()` generates a random 32-bit client ID, which is encoded in the update; changing client ID width/values changes bytes and compressed output. With client ID `1` raw state was 678,436 bytes, while a full 5-byte 32-bit ID (typical random) gave 811,780 bytes.
- **Fix / solution:** For the reproducible spike measurement, set `doc.clientID = 0xffffffff` before writing objects and document that production snapshots encode real client IDs. Do not compare hashes of independently created docs as content equality without fixing client IDs.
- **Evidence:** `tests/spikes/s2/snapshot-size.test.mjs` now deep-equals repeated measurements; fixed-ID snapshot raw 811,780 bytes / gzip 143,206 bytes.
- **Follow-up:** Production snapshot hashing should hash uncompressed state as specified, but restore/verification must not assume independently re-encoded docs produce the same hash unless client metadata/encoding matches.

### 2026-12-22 — Hocuspocus 4.11 `beforeHandleMessage` throw only sends a protocol CLOSE
- **Area:** S1 spike, `tests/spikes/s1/realtime.test.mjs`, `docs/realtime-protocol.md`, ADR-0001 rev 5
- **Symptom / problem:** Throwing in `beforeHandleMessage` blocked the update and cleared queued messages, but the provider reported close code `1000` and the raw WebSocket stayed OPEN. Calling `connection.webSocket.close(4400, reason)` before throwing delivered code `4400` + reason and closed the socket. On a raw close, provider `onClose`/`onDisconnect` callbacks each fired twice.
- **Root cause:** Hocuspocus `Connection.close()` sends only a protocol `CLOSE` message carrying `error.reason`; `error.code` is dropped and the socket is not terminally closed. The stock provider hardcodes code `1000` on protocol CLOSE. Provider 4.11 also wires close callbacks twice.
- **Fix / solution:** Recorded the normative explicit-close-then-throw sequence in `docs/realtime-protocol.md` §4 and ADR-0001 §2 Stage 2; tests pin both the stock failure and the explicit-close success. T1.7 must use `connection.webSocket.close(code, reason)` + throw for `4400`/`4409`.
- **Evidence:** `pnpm test:spike-s1` tests `(d)` stock and `(d)` explicit; removing the explicit `.close()` makes the test time out waiting for raw close.
- **Follow-up:** Make client close handling idempotent per session generation; verify both `4400` and `4409` in T1.7.

### 2026-12-22 — Hocuspocus read-only messages still reach `beforeHandleMessage`; raw hook bytes are the envelope
- **Area:** S1 spike, `tests/spikes/s1/realtime.test.mjs`, `docs/realtime-protocol.md`
- **Symptom / problem:** Viewer/commenter Sync Step2/Update messages are dropped by Hocuspocus before apply and never fire `onChange`, yet they still invoke `beforeHandleMessage` with `connection.readOnly === true`. The `update` argument is the full wire envelope (`varString(docName)+varUint(type)+body`), not just the Yjs update.
- **Root cause:** Hocuspocus gates writes inside `MessageReceiver.readSyncMessage` after the hook; the hook always receives raw message bytes.
- **Fix / solution:** Stage 0/1 must parse the envelope and extract the payload after `syncType`; Stage 2 must skip `connection.readOnly` connections to avoid shadow divergence (`docs/realtime-protocol.md` §1/§3). Test (b) proves extracted bytes equal `onChange.update`; test (a) proved the read-only behavior and that setting `readOnly=false` fails the test.
- **Evidence:** `pnpm test:spike-s1` tests `(a)`, `(b)`; viewer flag mutation fails `(a)`.
- **Follow-up:** T1.7 implements envelope parse and `readOnly` skip before shadow apply.

### 2026-12-22 — Provider `outgoingMessage` cannot count Sync Step2; wrap WebSocket `send`
- **Area:** S1 spike, `tests/spikes/s1/realtime.test.mjs`, ADR-0001 §5
- **Symptom / problem:** `HocuspocusProvider` emits typed `UpdateMessage` events, but Sync Step2 replies are generic `OutgoingMessage` events with `type`/`description` undefined and an empty `toUint8Array()`.
- **Root cause:** The provider emits the generic message wrapper without exposing the `MessageSender` encoder bytes.
- **Fix / solution:** Count outgoing sync messages by wrapping the `WebSocketPolyfill` and parsing the envelope header in `send(data)`, counting `messageType === 0 && syncType in {1,2}` (`docs/realtime-protocol.md` §5). Test `(d2)` proves step1/step2/update are distinguishable on the wire.
- **Evidence:** `pnpm test:spike-s1` test `(d2)`; Node `ws` subclass wrapper.
- **Follow-up:** Verify the browser WebSocket wrapper and parsing of `ArrayBuffer`/`Uint8Array` in `packages/crdt-client` (T1.2/T1.7); test batching behavior if `flushDelay` is enabled.

### 2026-12-22 — Per-board persist queue needs row lock before dedupe; ordered test notifications
- **Area:** S1 spike, `tests/spikes/s1/persist-queue.mjs`, `docs/realtime-protocol.md` §6
- **Symptom / problem:** Without `SELECT ... FROM boards WHERE id=$1 FOR UPDATE` before the duplicate lookup, two concurrent batches with the same `update_id` both missed the lookup and one failed with `board_updates_board_update_key`. Set-based `SELECT pg_notify(...) ... ORDER BY sequence` also did not safely guarantee notification enqueue order (target-list evaluation can precede sort).
- **Root cause:** Dedupe read and sequence allocation raced across transactions; PostgreSQL notification call order is defined by execution order of `pg_notify` invocations, not a set query's `ORDER BY`.
- **Fix / solution:** Lock the board row first, then dedupe (including within-batch duplicates), allocate with `RETURNING`, insert, and in spike instrumentation issue one awaited `pg_notify` call per committed row in sequence order. Test asserts notification sequence and `updateId` order match DB rows across two processes.
- **Evidence:** `pnpm test:spike-s1` persistence tests 5/5; removing `FOR UPDATE` or committed-row dedupe fails with the unique constraint; two-process run yields sequences `1..31` with one shared row.
- **Follow-up:** T1.8 uses BigInt-safe sequence math, Redis publish only after COMMIT, and retry/idempotency/fault-injection coverage.

### 2026-12-22 — S3: AI marker must be outside undo scope and in the same update
- **Area:** S3, `tests/spikes/s3/apply.mjs`, ADR-0004
- **Symptom / problem:** Ctrl+Z must remove every AI create/patch in one step while the `aiJob:<id>` marker survives so fallback cannot re-apply an undone result; result and marker must also travel in one Yjs update.
- **Root cause:** `Y.UndoManager` tracks only its configured scope; if the marker lived in `objects` it would be undone, and separate transactions would let marker/result diverge or split undo capture.
- **Fix / solution:** `applyProposal` validates the proposal, writes the marker in `boardMeta` and all creates/patches in one `doc.transact(origin=local)`; `createUndoManager` tracks only `objects` on the local origin. Replay test asserts marker + result are in one captured update.
- **Evidence:** `tests/spikes/s3/undo.test.mjs` (one-step undo/redo, remote edit survive, marker retained) and lost-report fallback test pass; mutation removing `boardMeta.set(markerKey, marker)` fails 3 undo tests.
- **Follow-up:** T1.7 must reject changes/removals of `aiJob:*` markers; T4 client/fallback appliers must keep this transaction/undo-scope split.

### 2026-12-22 — S3: Revert staleness check compares against applied `set`, not `expect`
- **Area:** ADR-0004 revert, `tests/spikes/s3/apply.mjs`
- **Symptom / problem:** ADR-0004 said restore `undo` only if current values equal the proposal's `expect`; after apply current values equal `set`, so a literal implementation would never restore untouched patches.
- **Root cause:** Pre-apply expectation was confused with post-apply state.
- **Fix / solution:** `revertProposalInDoc` restores only when every field in the patch's `set` still equals the applied value; `null` undo values delete the key. ADR-0004 rev 5 corrected the rule. Test edits `noteA.text` (unpatched -> preserved) and `noteB.x` (patched field changed -> patch skipped).
- **Evidence:** `pending timeout fallback applies server-side, clients converge, and revert compensates once`; disabling the guard restores edited `noteB` and fails the test.
- **Follow-up:** Keep `expect` for apply-time staleness only; revert always compares against `set` values.

### 2026-12-22 — S3: No-op apply must not claim a marker; all-stale fallback is `skipped`
- **Area:** `tests/spikes/s3/apply.mjs`, `tests/spikes/s3/jobs.mjs`
- **Symptom / problem:** All-stale fallback initially reported `applied`/`markerPresent:true`/`appliedNow:true` although `applyProposal` skipped everything before writing a marker.
- **Root cause:** `applyProposal` unconditionally returned `noop:false`, and fallback assumed a marker existed after calling it.
- **Fix / solution:** Track a `mutated` flag and return `noop:!mutated`; `applyFallback` checks actual marker presence and, when nothing was applied, leaves doc/marker untouched and transitions `apply_state='skipped'` with `result:{applied,skipped}`. Added an all-stale fallback test first.
- **Evidence:** New test failed before the fix (`applied` vs `skipped`), passes after; `pnpm test:spike-s3` 11/11.
- **Follow-up:** T4.5 preserves `skipped` distinct from `failed` and leaves `applied_via` null.

### 2026-12-22 — S3: Spike seeding and deterministic IDs must follow the real job lifecycle
- **Area:** `tests/spikes/s3/realtime.mjs`, `fixtures.mjs`, `fallback-revert.test.mjs`
- **Symptom / problem:** Initial real-time undo tests timed out waiting for client sync; fallback tests read `undefined` frame objects because fixtures derived UUIDv5 IDs from fixed `JOB_ID` while the DB row generated a random job UUID.
- **Root cause:** In-memory Hocuspocus has no persistence: seeding a direct doc then disconnecting before clients connected lost the state. Deterministic proposal IDs must derive from the actual job row's ID, not a fixture placeholder.
- **Fix / solution:** Connect clients and wait for sync before seeding through a direct connection (broadcast replication), and create an explicit `jobId` per job deriving the proposal from it. `directTransactor` now returns callback results needed by fallback/revert.
- **Evidence:** Earlier failures reproduced; `pnpm test:spike-s3` 11/11; seeding connected clients receives baseline and server transactions broadcast to both clients.
- **Follow-up:** Production persistence owns doc reload/seeding; always thread the real `job_id` into proposal IDs and `createdAt`.

### 2026-12-23 — S4: Playwright `route.fulfill` shell blocks loopback WebSocket via Local Network Access
- **Area:** S4 offline spike, `tests/spikes/s4/browser.mjs`, `offline.test.mjs`
- **Symptom / problem:** Offline reload worked, but pages whose document was fulfilled by `context.route()` could not open the real loopback Hocuspocus WebSocket: the raw socket got `error`/close `1006`, and reconnect convergence timed out. A page served normally by the local static server connected fine.
- **Root cause:** Chromium's Local Network Access / Private Network Access checks treat a document fulfilled via Playwright routing as a public source, so handshakes to `127.0.0.1` are blocked even after `context.setOffline(false)`.
- **Fix / solution:** `launchBrowser()` launches Chromium with `--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessRespectPreflightResults,PrivateNetworkAccessSendPreflights,BlockInsecurePrivateNetworkRequests` (commented as spike-only) so fulfilled offline shells can reach the real loopback WebSocket. WebSocket, IndexedDB, PostgreSQL and browser offline state remain real; only the local-network address-space check is disabled.
- **Evidence:** `reloadPageWithCachedShell` reconnect test passes and converges A/B/server/PostgreSQL; raw loopback WS probe opened only after the flag.
- **Follow-up:** Do not copy this flag into production or as a substitute for a real service worker; production offline shell is T3.1/T3.2 (service worker/cached app shell).

### 2026-12-23 — S4: Server saved-ack counters are per connection; reset client counters on reconnect
- **Area:** S4 offline spike, `tests/spikes/s4/src/offline-app.js`, `server.mjs`, `docs/realtime-protocol.md` §5
- **Symptom / problem:** After three offline/online cycles in the storm test, A was stuck in `Saving` with `sentN: 10`, `ackedN: 3`, `journalCount: 6` even though A, B, the server doc and PostgreSQL had converged. A stateless `saved` ack `n` arrived and advanced `ackedN` by only one per connection.
- **Root cause:** The Hocuspocus server counts accepted Sync Step2/Update messages per WebSocket connection (`acceptedCounts` keyed by connection) and restarts `n` at 1 after every reconnect, while the spike client accumulated `sentN`/`ackedN` across reconnects in one session. The ack mapping therefore lagged and never satisfied `ackedN >= sentN`.
- **Fix / solution:** Follow ADR-0001 §5 literally: reset `sentN`, `ackedN` and `revisionAtLastSend` when a new counting WebSocket is created (each reconnect), matching the server's per-connection counter. The new connection's Sync Step2 carries offline edits and its ack clears the journal; messages on inactive sockets are ignored. If a client ever keeps session-wide counters, it must map `socket.sentBase + n` instead (documented in `realtime-protocol.md` §5).
- **Evidence:** `tests/spikes/s4/offline.test.mjs` storm/reconnect tests pass; the earlier session-wide counter implementation failed with the `Saving` state above until fixed.
- **Follow-up:** T1.2/T3.1 must keep the server and client reset scopes identical (per connection), or define an explicit session-ack contract; test reconnect storms and journal clearing after reconnect.

### 2026-12-23 — S4: Hocuspocus unloads in-memory docs; replay committed updates in `onLoadDocument`
- **Area:** S4 offline spike, `tests/spikes/s4/server.mjs`, `src/offline-app.js`
- **Symptom / problem:** A directly seeded baseline document disappeared when the direct connection closed, and tests reading server state could see a fresh empty doc. Also `IndexeddbPersistence.clearData()` returned before the underlying `deleteDatabase` request completed, racing the post-reset check of stored state.
- **Root cause:** Hocuspocus drops an unloaded document when its last connection disconnects unless persistence reloads it; the spike uses a real PostgreSQL update log, so `onLoadDocument` must replay `board_updates`. y-indexeddb's `clearData()` triggers `deleteDB` without awaiting it.
- **Fix / solution:** `onLoadDocument` selects committed `board_updates` for the board ordered by `sequence` and applies them to the new Y.Doc before serving; `seedServerDocument` seeds through a direct connection and tests call `realtime.flush()` to commit. Demotion reset awaits `oldPersistence.clearData()`, then explicitly awaits `indexedDB.deleteDatabase(boardDbName)` (and the journal DB) before creating the fresh doc/persistence.
- **Evidence:** Offline reload/reconnect and demotion reset tests pass; server doc equals replayed PostgreSQL log; post-reset stored board state has no old edits and a new `clientID`.
- **Follow-up:** Production T1.2/T1.8 still owns snapshot + tail loading and compaction; reset flows in T1.9/T3.1 must await deletion explicitly and ensure sibling tabs are coordinated.
