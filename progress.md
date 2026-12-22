# Mirro — Progress Tracker

Status: v4 engineering docs reviewed; implementation has not started. This file tracks the document audit, accepted decisions and the Phase 0 onward plan.

Last updated: 2026-12-22

## 1. Scope reviewed

- `agents.md`, `README.md`
- `docs/architecture.md`, `docs/crdt-design.md`, `docs/data-model.md`
- `docs/api-contract.md`, `docs/security.md`, `docs/testing-strategy.md`
- `docs/ai-spec.md`, `docs/ui-spec.md`, `docs/env.md`, `docs/deployment-verification.md`
- `docs/backlog.md`, `docs/review-response-v4.md`
- `docs/decisions/ADR-0001` through `ADR-0005`

No shared docs or contracts were modified in this pass. All contract changes below are proposals for the integrator.

## 2. Accepted decisions

| ID | Decision | Resolution |
|---|---|---|
| D1 | REST DELETE on tombstoned/missing objects | `DELETE` on an existing tombstoned object returns `204` (idempotent). `DELETE` on an unknown object returns `404`. `crdt-design.md` §4's `404` rule applies to `PATCH`, reads and restore, not delete. |
| D2 | Version retention | ADR-0005 is authoritative: last 50 auto checkpoints, all manual versions and all `restore_backup` versions. Remove the `100`-version cap from `data-model.md` §10. The 30-day auto-checkpoint age cap is not in ADR-0005; remove it unless an ADR amendment adds it. |
| D3 | AI fallback sweeper and apply marker | When the `aiJob:<job_id>` marker exists, read `marker.via` and set `applied_via` from it. A server-applied job recovered after a crash must remain `applied_via='server'` so revert is available. |
| D4 | Stage 2 required fields | Require `z` on a surviving object, matching the canonical `BoardObject` schema. Gateway creates fill `z = max(z) + 1`. |
| D5 | AI timeout | Use `AI_JOB_TIMEOUT_MS` (default 90 s) as the single hard per-job timeout. Remove the conflicting "request timeout 60 s" wording from `ai-spec.md` §7. |
| D6 | Performance benchmark and eval hooks | Performance CI may run against the eval-enabled build/backend and use `window.__mirro`, with the condition and hook overhead documented. Normal-build CI must continue to prove the bundle contains no eval hooks. |

## 3. Proposed additive contract changes (for the integrator)

These are additive or clarifying only; no shared contract has been changed here.

1. **`board_updates.origin`**: add `repair`. ADR-0001 §2 Stage 3 queues repair transactions with `origin="repair"`, but `data-model.md` §3 only permits `user|ai|restore|eval`. Allow `actor_id` to remain null for repairs.
2. **AI job result**: add nullable `ai_jobs.result jsonb` and an optional `result` field to `GET /api/ai/jobs/{job_id}`, containing `{applied, skipped}` per `ai-spec.md` §5. Neither the table nor the response currently has a place for it.
3. **Claim lease field naming**: keep the wire field `lease_expires_at` from `api-contract.md` §8; alias `claim_expires_at AS lease_expires_at` in the claim query or document the mapping explicitly. ADR-0004 and `data-model.md` use `claim_expires_at`.
4. **AI error codes**: add `JOB_TIMEOUT` to the error list in `ai-spec.md` §1 (ADR-0003 already uses it). Reword `security.md` §9 so missing-dependency updates are described as `4409 resync` (not a rejection/strike).
5. **Job idempotency key nullability**: specify `ai_jobs.idempotency_key` as nullable (Postgres unique constraints allow multiple NULLs) or server-generated when the header is absent, matching the optional `Idempotency-Key` contract.

## 4. Clarifications

- **Two-process sequence test**: `testing-strategy.md` §7 requires a gap-free sequence test against two backend processes. `ADR-0001` says never run two core instances at once. Scope the ADR rule to production deploys; allow two processes in S1/CI to prove O3.
- **`degraded` board state**: ADR-0001 marks a board `degraded`, but `boards` has no such column. Treat it as per-instance runtime/metric state unless it must survive restart.
- **ADR metadata**: ADR-0001 and ADR-0004 say `Accepted (rev 3)` while the docs are v4. Align the revision labels before contracts freeze.

## 5. Phase progress

| Phase | Scope | Status |
|---|---|---|
| Docs | Engineering constitution, architecture, contracts, ADRs | Reviewed; decisions above accepted |
| Phase 0 | T0.1 scaffold, T0.2 contracts/schema, T0.3 migrations, T0.4 CI build-integrity, spikes S1–S5 | Not started |
| Phase 1 | Backend skeleton, realtime, auth, eval hooks + gateway, web skeleton, eval harness, validation, persistence queue, recovery | Not started |
| Phase 2 | Canvas tools, connectors/frames, pan/zoom, undo, presence, concurrency, compaction/retention | Not started |
| Phase 3 | Offline, versions/history, comments, sharing/roles, journal/reapply | Not started |
| Phase 4 | AI job infrastructure, cluster/diagram/summary, client apply/claim/revert, worker isolation | Not started |
| Phase 5 | Benchmark, export/templates, delivery docs, bonus, final bug bash | Not started |

## 6. Immediate next steps

1. Apply the accepted document corrections and additive contract changes through the integrator-owned `docs/**` and `packages/**` paths.
2. Start T0.1: pnpm workspace scaffold, strict TypeScript, lint, CI skeleton, single-Yjs override and `.env.example`.
3. Start S1 (Hocuspocus spike) first; ADR-0001 depends on the `beforeHandleMessage` veto and save-ack hooks.
4. Freeze contracts at v1 after S1–S5 report.

## 7. Open assumptions and risks

- Browser entry URL assumption: `/b/:boardId?token=<token>` (also `#token=`).
- Backend host, PostgreSQL provider, default OpenRouter model and benchmark environment are not yet confirmed.
- S1 must prove the validation/close/save-ack behavior; otherwise the custom Yjs WebSocket-server fallback is required.
- The shadow document roughly doubles per-board memory; measure in S2 before sizing the host.
- The eval harness must remain green against the deployed environment at every phase.
