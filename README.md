# Mirro engineering docs (v4)

Engineering constitution and architecture contracts for Mirro, a realtime collaborative whiteboard with an AI facilitator.

## Read order
1. `agents.md` — rules every coding agent follows.
2. `docs/decisions/` — ADR-0001 (mutation model + durability), 0002 (Vercel + single backend), 0003 (AI provider/worker), 0004 (AI apply + undo), 0005 (deletion + restore).
3. `docs/architecture.md`, `docs/crdt-design.md`, `docs/data-model.md`
4. `docs/api-contract.md`, `docs/security.md`
5. `docs/ai-spec.md`, `docs/ui-spec.md`, `docs/env.md`, `docs/deployment-verification.md`
6. `docs/testing-strategy.md`, `docs/backlog.md`

## Stack
React + Vite + TypeScript + Konva (Vercel) · Yjs + Hocuspocus · Fastify backend (API + realtime + AI worker; one image with `PROCESS_ROLE`, always-on host) · PostgreSQL (Neon/Supabase) · OpenRouter (any OpenAI-compatible model). Redis only for the two-instance bonus.

## What changed from v1
- Hybrid mutation model: raw Yjs from editors (validated before apply), read-only sockets for viewer/commenter, gateway for REST/AI-fallback/restore.
- Durability contract defined (D1–D5).
- Deployment fits Vercel: only the web app is on Vercel; the realtime backend needs a persistent host.
- Tombstone deletes; versions own full state blobs; restore via compensating transaction with backup.
- AI: TypeScript worker; client-claim apply so Ctrl+Z works; per-object staleness; proposal schemas specified.
- Schema fixes: `schemaVersion` in `boardMeta`, flat/nested style, `z` order, signed connector deltas, no `updatedAt/By`.
- Added missing endpoints (auth, versions, share accept, notifications), env doc, UI spec with eval test hooks, backlog with spikes.
- Rev 2 (review priorities): raw Yjs update validation (since redesigned in v4); defined apply/broadcast/commit/ack ordering with gap-free sequences and a computed save acknowledgement; AI claim/fallback/idempotency state machine with leases and fencing; Vercel + WebSocket verification checklist; snapshot/version compression and retention; AI worker isolation (separate role, least-privilege DB, resource caps); evaluation hooks locked behind build-time and runtime flags with a CI bundle check.

## What changed in v4
See `docs/review-response-v4.md` for the reasoning.
- Updates are validated on a shadow doc **before** apply (decoding bytes cannot validate overwrites).
- Gateway writes commit first, then publish; inverse-edit rollback removed.
- "Saved" is driven by a per-connection commit count (delete-only changes do not move the state vector).
- Rejected or demoted clients keep a recovery copy.
- AI apply writes a marker so an undone result is not re-applied.
- Sequence writer dedupes before allocating; struct limits raised; snapshots verified before pruning.

## Open assumptions to confirm
1. Browser entry for graders: `/b/:boardId?token=<token>` (also `#token=`). Confirm if the organizers say otherwise.
2. Backend host (default Fly.io, always on) and Postgres (Neon/Supabase).
3. Default OpenRouter model slug (choose and test all three AI features).
4. Benchmark environment for the 2-second target (record local and deployed).
5. Deadline (backlog assumes phases can be cut per `backlog.md` §8).

## First milestone
Phase 0 spikes S1–S5, then the Phase 1 vertical slice:
1. Create evaluation session.
2. Two browsers on one board via `/b/:id?token=`.
3. Create a sticky in A; see it in B and via REST GET.
4. REST POST appears live in both browsers.
5. Viewer WebSocket write is ignored.
6. Restart backend; state recovered from PostgreSQL.
7. Same checks pass against the deployed URLs.
