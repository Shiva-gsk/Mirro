# Mirro — Engineering Constitution

## Mission
Build a reliable, realtime collaborative whiteboard with an AI facilitator, scored by an automated grader plus review. Correctness, security, recoverability and predictable integration come before polish, but every mandatory feature must be usable end to end.

## Baseline decisions (changes need an ADR in `docs/decisions/`)
- Frontend: React + TypeScript + Vite, deployed on Vercel. Canvas: Konva behind a renderer adapter.
- CRDT: Yjs. Realtime: Hocuspocus inside the backend process.
- Backend: one Node + TypeScript + Fastify process (`services/backend`) with modules `api`, `realtime`, `gateway`, `ai`. Deployed to an always-on container host (ADR-0002).
- Persistence: PostgreSQL (Neon/Supabase). Redis only for the two-instance bonus.
- AI: TypeScript, OpenAI-compatible provider (OpenRouter default) (ADR-0003).
- Monorepo: pnpm workspaces. One copy of `yjs` in the whole workspace (use `pnpm.overrides`; duplicate Yjs causes subtle bugs).
- Local dev: Docker Compose (backend + postgres). No Dockerfile for the web app.

## Repository ownership
- `apps/web/**` — canvas and UI.
- `services/backend/src/api/**` — REST, auth, comments, notifications, eval routes.
- `services/backend/src/realtime/**` — Yjs docs, WebSocket auth, validation and normalization, persistence, compaction.
- `services/backend/src/gateway/**` — MutationGateway.
- `services/backend/src/ai/**` — job runner, provider, proposals, layout, fallback applier. The worker part never imports `gateway` or `realtime` (lint-enforced).
- `packages/contracts/**` — zod schemas + generated types for REST, AI proposals, events.
- `packages/board-schema/**` — object validation, defaults, templates, `objectsToSvg`.
- `packages/crdt-client/**` — browser provider, IndexedDB, undo helpers.
- `infra/**` — Dockerfile, compose, migrations, `vercel.json`, deploy config.
- `tests/**` — acceptance, eval-harness, concurrency, offline, permissions, performance.
- `learnings.md` — shared, append-only problem/solution scratchpad (root).

The integrator owns `packages/**`, `docs/**` and cross-module integration. Other agents propose **additive** contract changes by PR; breaking changes need an ADR.

## Non-negotiable invariants
1. A board's canonical state is its Yjs document.
2. Writers: browser owner/editor updates over WebSocket (validated before apply), and gateway commands for REST, AI fallback, revert and restore (ADR-0001). There is no other write path; no second object store.
3. PostgreSQL is the recovery source. Redis is never durable.
4. Presence/cursors are ephemeral and never persisted.
5. Object identity is the stable ID; array position or z-order is never identity.
6. Server-side authorization is authoritative. Viewer/commenter WebSocket connections are read-only.
7. Durability contract D1–D5 in ADR-0001 holds. "Saved" is shown only after the commit ack. Gateway writes are never visible before commit. No inverse-edit rollback.
8. AI output is untrusted: zod-validate, semantic-validate, permission-check, and cap sizes before application.
9. Version restore is a new compensating transaction, never a document swap.
14. Unsaved user work is never deleted without first saving a recovery copy (ADR-0001 §6).
10. No agent silently changes a shared contract.
11. Editor WebSocket updates are accepted only through the validation in ADR-0001 §2; the order of validate, apply, commit and ack follows ADR-0001 §4.
12. The AI worker has no write path to board state: no gateway import, a least-privilege DB role, and every application of a proposal follows ADR-0004 (claim, fallback, deterministic IDs).
13. Evaluation-only UI hooks exist only in builds with `VITE_EVAL_MODE=true` and activate only when the backend reports `eval_mode: true`.

## Evaluation compatibility (grader-facing; highest risk of silent point loss)
- The four hooks (`POST /api/eval/session`, `GET/POST /api/boards/{id}/objects`, `PATCH .../objects/{id}`) keep their exact shapes. See `api-contract.md` §2.
- Hooks must work with only the documented fields. Defaults fill the rest. Unknown fields are stripped, not rejected.
- No 429s for eval-scoped tokens under the grader's concurrency.
- Hooks write through the gateway so open browsers see changes live; WebSocket edits are visible via GET.
- `EVAL_MODE` and `VITE_EVAL_MODE` default off; both on in the evaluation deployment.
- The web app exposes the eval test hooks in `ui-spec.md` §4 only in builds with `VITE_EVAL_MODE=true` (and only when the backend reports `eval_mode`). CI proves the normal bundle contains none of them.

## Standing rules (apply to every task)
1. **Trace to the checklist.** Every task states which row of the scoring table / requirement ID it serves (`backlog.md` matrix). Don't build unscored extras before the core is done.
2. **Contracts first.** Code against `packages/contracts`, not against another agent's code.
3. **Vertical slices.** Each merge leaves `main` deployable and the eval harness green.
4. **Deploy early, test the deployment.** The grader uses the live URL. Run `tests/eval-harness` against the deployed environment each phase.
5. **Failure-first testing.** For each feature, write the unauthorized, malformed, offline, and crash-recovery cases before polishing the happy path.
6. **Performance budgets from day one.** Seed a 2,000-object board; track cold load, frame time and update latency in CI. Never trade correctness for a benchmark.
7. **Distrust client, AI and Redis.** Validate at every boundary.
8. **No hidden state.** Ephemeral (cursors, selection) and durable (objects) data stay separate.
9. **Timebox spikes and cut early.** If a task exceeds its estimate by 2x, stop and report; the integrator decides to cut or re-scope.
10. **Small PRs, one concern each**, with tests. Reviewer checks the diff, not the summary.
11. **Reproducible setup.** `pnpm i && docker compose up` works from a clean clone; `.env.example` is complete; a seed script creates demo data.
12. **Observability minimum.** Request/correlation IDs in logs; counters for accepted/rejected updates, reconnects, persistence latency, AI job state. Never log tokens or board content.

## Development rules
- Strict TypeScript, no `any`; zod validation at every boundary.
- Migrations for every schema change; no manual schema edits.
- No secrets, local DBs, or build output in git (the repo is public). No real user data.
- No mock implementations in production paths; fakes live under `tests/` and are injected by config.
- Retries are idempotent (`requestId`, deterministic AI object IDs).
- Group drag/resize into one transaction; do not persist per-pointer-event updates.
- Build incrementally, by maintaining a clear progress file, and make sure the changes are committed to git per feature.
- Read `learnings.md` before starting related work; append new findings instead of rewriting history.

## Required workflow for features and major changes
Every new feature, bug fix, refactor, or other major change follows this loop. It is not optional.

1. **TDD first.** Load and follow the `tdd` skill.
   - Agree the public seams (interfaces) with the integrator before writing tests.
   - Work in vertical slices: one failing test -> minimal implementation -> refactor.
   - Tests verify behavior through public interfaces, not private methods or implementation details.
   - No implementation starts before a failing test exists. Refactoring happens in the review stage, not the red -> green loop.
2. **Code review before merge.** Load and follow the `code-review-and-quality` skill.
   - Review every change across correctness, readability, architecture, security and performance.
   - Review the tests first; verify they fail if the behavior regresses (mutation check where practical).
   - Label findings as Critical, Required, Optional or Nit; record the verdict in the handoff.
   - A change is not done until the review is approved.
3. **Capture learnings.** Record every non-trivial problem, failed approach and the solution in `learnings.md`.
   - Include date, area, symptom, root cause, fix and relevant files/tests.
   - Read `learnings.md` before touching the same area again.

## Git rules
- The public GitHub repo is created only after the brief unlocks. Work before then stays local or in docs.
- Trunk-based: short-lived branches, squash-merge, conventional commit messages, CI required.
- Commit history should tell the story (spike -> slice -> feature -> hardening). No giant "everything" commits.

## Definition of done
- Acceptance criteria met; unit + integration tests pass; error and unauthorized paths tested.
- TDD loop followed: tests were written first at the agreed seams and fail without the implementation.
- Code review completed with the five-axis checklist and approved.
- Contracts and docs updated; ADR written if a decision changed.
- `learnings.md` updated for any non-trivial issue encountered.
- Eval harness still green.
- No unrelated files or other agents' areas modified.
- Handoff report delivered.

## Agent handoff template
1. Scope completed (task IDs).
2. Design decisions and deviations.
3. Files changed.
4. Contracts added/changed (additive?).
5. Commands run and exact test results.
6. Manual verification steps.
7. Known limitations/risks.
8. Blocked-on items.


## Priority order
Correctness -> security -> durability -> eval compatibility -> integration -> performance -> polish.
