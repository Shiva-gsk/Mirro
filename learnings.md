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
