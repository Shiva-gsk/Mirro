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
