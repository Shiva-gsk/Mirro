# Mirro — Engineering Constitution

## Mission
Build a reliable, realtime collaborative whiteboard with an AI facilitator. Correctness, security, recoverability, and predictable integration take priority over visual polish.

## Baseline decisions
- Frontend: React + TypeScript.
- Canvas: Konva (React-Konva) for the first implementation; keep rendering behind an adapter so it can be replaced.
- CRDT: Yjs.
- Realtime: Node.js + TypeScript + Hocuspocus (or a thin Yjs WebSocket server if Hocuspocus constraints require it).
- API: Node.js + TypeScript + Fastify.
- Persistence: PostgreSQL.
- Cross-instance coordination and job queue: Redis + BullMQ.
- AI worker: Python, accessed through a versioned internal job contract.
- Local development: Docker Compose.
- Monorepo package manager: pnpm for JS/TS; Python dependency management is owned by the AI service.

Any change to these choices requires an ADR in `docs/decisions/` before implementation.

## Non-negotiable invariants
1. A board has one canonical logical state: its Yjs document.
2. Browser, REST, and AI-originated board mutations must enter the same authorized CRDT mutation pipeline.
3. PostgreSQL is the durable recovery source. Redis Pub/Sub is not durable storage.
4. Presence/cursors are ephemeral and must not be persisted as board content.
5. Every object has a stable ID. Array position is never identity.
6. Server-side authorization is authoritative. Client UI restrictions are convenience only.
7. An acknowledged mutation must meet the durability contract documented in `crdt-design.md`.
8. AI output is untrusted input and must be schema-validated and permission-checked before application.
9. Historical restore creates a new current-state mutation; it does not rewind or replace the live CRDT document.
10. No agent may silently change a shared contract.

## Repository and ownership
- `apps/web/**`: canvas and collaboration UI.
- `services/api/**`: auth, workspace/board metadata, comments, notifications, evaluation routes.
- `services/realtime/**`: Yjs document lifecycle, WebSocket sync, awareness, mutation gateway, persistence integration.
- `services/ai-worker/**`: AI job execution and structured proposals. It does not write board state directly.
- `packages/contracts/**`: shared API/AI/event schemas and generated TypeScript types.
- `packages/board-schema/**`: canonical board object validation and defaults.
- `packages/crdt-client/**`: browser-side Yjs provider, IndexedDB persistence, undo helpers.
- `infra/**`: Docker, migrations, deployment configuration.
- `tests/**`: cross-service acceptance, concurrency, offline, permissions, and performance tests.

The architect/integrator owns `packages/**`, architecture docs, and cross-service integration. Agents must request changes to shared contracts rather than independently editing them.

## Development rules
- Read the relevant architecture and contract documents before coding.
- Use strict TypeScript. Avoid `any`; validate all untrusted input at boundaries.
- Keep modules cohesive and dependencies one-directional.
- Use migrations for schema changes; never mutate production schema manually.
- Do not commit secrets, local databases, generated build output, or real user data.
- Do not leave mock implementations in production paths.
- Add tests with every feature and bug fix.
- Log structured metadata, never bearer tokens, share tokens, or private board content by default.
- Every async job has an ID, state, timestamps, retry policy, and failure reason safe for clients.
- Make retries idempotent.

## Board mutation rules
- The canonical board state is a Yjs document with named shared types defined in `crdt-design.md`.
- Mutations must be validated by the server against the authenticated principal and current board role.
- The REST evaluation endpoints must call the same mutation gateway used by realtime clients.
- Do not accept arbitrary client-authored raw Yjs updates as trusted merely because Yjs can merge them. The server must enforce authorization and object-level constraints. Prefer command-based mutation for protected operations.
- Use Yjs Awareness for cursors and transient selection presence.
- Group drag/resize operations into sensible transactions; do not persist every raw pointer event.
- Do not persist cursor updates or high-frequency ephemeral telemetry.

## Security rules
- Authenticate every API request and WebSocket handshake.
- Authorize every board operation server-side.
- Recheck or invalidate active sessions when membership/role changes.
- Enforce object type, numeric bounds, text limits, payload size, and rate limits.
- Use cryptographically random share tokens; store only hashes; support expiry and revocation.
- Never trust user IDs, roles, board IDs, or ownership claims supplied by clients without resolving them server-side.
- Protect AI job creation and result application with board-level permissions.
- Treat model output and imported content as untrusted.

## Performance rules
- Acceptance target: 2,000-object board initial load under 2 seconds in the defined benchmark environment.
- Use viewport culling and spatial indexing when justified by profiling.
- Avoid whole-board React rerenders for individual object or cursor changes.
- Batch persistence and network updates without violating the durability contract.
- Measure cold load, warm load, interaction latency, frame time, and memory.
- Never trade away convergence or authorization correctness for a benchmark.

## Definition of done
A task is done only when:
- Acceptance criteria are met.
- Unit and relevant integration tests pass.
- Error and unauthorized paths are tested.
- Shared contracts and docs are updated.
- Observability is sufficient to diagnose failures.
- No unrelated files or agent-owned areas were modified.
- The handoff reports files changed, commands run, test results, known limitations, and follow-up risks.

## Agent handoff template
Every agent must report:
1. Scope completed.
2. Important design decisions.
3. Files changed.
4. Contracts added/changed.
5. Tests run and exact results.
6. Manual verification steps.
7. Known limitations and risks.
8. Any work blocked on another agent.

## Priority order
Correctness → security → durability/recovery → integration → performance → usability polish.
