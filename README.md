# Mirro engineering docs

This bundle contains the initial engineering constitution and architecture contracts.

## Files
- `agents.md` — rules every coding agent must follow.
- `docs/architecture.md` — services, boundaries, communication, deployment.
- `docs/crdt-design.md` — Yjs model, mutation pipeline, offline, history, convergence.
- `docs/data-model.md` — PostgreSQL entities and canonical board object schema.
- `docs/api-contract.md` — evaluation hooks and service/API contracts.
- `docs/security.md` — threat model and authorization requirements.
- `docs/testing-strategy.md` — acceptance, concurrency, offline, AI, and performance tests.

## Assumptions
The initial stack is React/TypeScript, Konva, Yjs, Hocuspocus, Fastify, PostgreSQL, Redis/BullMQ, Python AI worker, and Docker Compose. These are proposed defaults, not immutable requirements. Changes should be recorded as ADRs before implementation.

## Important open decisions
1. Exact auth provider and login method.
2. Whether the evaluator requires a specific deployment platform or URL.
3. Whether AI calls may use external model APIs, and which provider/model is available.
4. Exact historical restore semantics (whole board only is assumed initially).
5. Exact benchmark environment for the 2-second load target.

## First implementation milestone
Prove this vertical slice before broad parallel implementation:
1. Create evaluation session.
2. Connect two browsers to one board.
3. Create an object in browser A.
4. Observe it in browser B and REST GET.
5. Restart realtime service.
6. Verify the object is recovered from PostgreSQL.
