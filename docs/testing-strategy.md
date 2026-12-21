# Mirro — Testing and Acceptance Strategy

## 1. Testing philosophy

Test the system through public interfaces wherever possible. Unit tests are useful but cannot prove collaboration, persistence, offline recovery, or cross-instance correctness.

Every feature must include:
- Unit tests for pure logic and validation.
- Service integration tests.
- Permission and negative-path tests.
- End-to-end tests for user-visible workflows.
- Observability sufficient to diagnose failures.

## 2. Test environments

### Local
Docker Compose with web, API, realtime, AI worker, PostgreSQL, and Redis.

### CI
- Start PostgreSQL and Redis as service dependencies.
- Apply migrations from an empty database.
- Run unit and integration tests.
- Run browser tests against real services.
- Run a smaller concurrency suite on every PR.
- Run full load/performance suite on main or scheduled builds.

### Evaluation
Deploy with `EVAL_MODE=true` only for the evaluation environment. Verify the public repository and deployment use the same code path as local tests.

## 3. Evaluation endpoint contract tests

1. `POST /api/eval/session` returns board ID and all four tokens.
2. Owner/editor/commenter/viewer can read the board.
3. Owner/editor can create and patch objects.
4. Commenter/viewer cannot create or patch objects.
5. `GET` reflects browser-originated and REST-originated changes.
6. REST-originated changes are received by already connected browsers through realtime sync.
7. Invalid object type, coordinates, dimensions, and oversized text are rejected.
8. Tokens cannot access another evaluation board.

## 4. Realtime tests

### Concurrent creation
- Connect six browser clients, preferably across two realtime instances.
- Each creates at least 100 objects with unique IDs.
- Assert all expected IDs exist through REST GET and in every browser.
- Assert no duplicate IDs or missing objects.

### Concurrent patching
- Patch different fields on the same object concurrently.
- Assert replicas converge.
- Patch the same field concurrently.
- Assert all replicas converge to the same deterministic result.

### Presence
- Verify cursor/name visibility.
- Verify cursor changes do not create durable board updates.
- Verify disconnect clears presence.
- Verify cursor rate limiting.

### Multi-instance
- Connect clients to different realtime instances.
- Edit on each side.
- Assert both sides converge.
- Stop Redis temporarily, restore it, and verify state-vector resync repairs missed fan-out.

## 5. Offline and reconnect tests

1. Load board and enable IndexedDB persistence.
2. Disconnect browser A from network.
3. Browser B creates and updates objects.
4. Browser A edits existing and new objects offline.
5. Reload browser A while offline.
6. Reconnect A.
7. Assert accepted updates converge in all clients and REST GET.
8. Repeat with A's role revoked while offline; unauthorized local changes must not enter shared state.

Test reconnect storms and duplicate update submission.

## 6. Persistence and history tests

- Write updates, kill realtime process, restart, and verify state.
- Kill process after DB commit but before broadcast; reconnecting client must receive update.
- Kill process before DB commit; mutation must not be falsely acknowledged.
- Compact while writes are happening.
- Verify snapshot plus tail updates reconstruct exact current state.
- Restore historical version while clients are connected.
- Verify restore is a new update and history remains available.
- Verify compaction does not delete data needed by retained versions.

## 7. Canvas tests

- Create, select, move, resize, edit text, and delete all supported types.
- Pan and zoom across large positive and negative world coordinates.
- Verify screen/world coordinate transformations.
- Verify connectors follow moved objects and dangling connector policy.
- Verify frame containment, unparenting, and cycle prevention.
- Verify undo/redo with local and remote changes.
- Verify selection and presence do not pollute durable board state.

## 8. AI tests

### Clustering
- Selected IDs only.
- Empty and single-note selection.
- Invalid/unknown IDs.
- Model returns malformed JSON.
- Job retry does not duplicate cluster frames.
- Concurrent note edits cause stale-result handling.

### Diagram
- Valid URL-shortener prompt.
- Empty/oversized prompt.
- Invalid edge endpoint.
- Unsupported node type.
- Excessive node count.
- Apply result as one identifiable undoable transaction.

### Summary
- Empty board.
- Large board.
- Action items without invented owners/deadlines.
- Summary uses a consistent snapshot.
- Failed provider and retry.
- Job progress and terminal status.

For every AI feature verify: queued → running → succeeded/failed, result validation, authorization recheck, durable CRDT application, broadcast to clients, and undo behaviour.

## 9. Comments and notifications
- Create comment on board and object.
- Reply to thread.
- Resolve/reopen.
- Mention valid board member.
- Reject mention of non-member.
- Notification is created once despite retry.
- Viewer cannot comment.
- Commenter can comment but cannot edit canvas objects.

## 10. Performance benchmark

Define and record benchmark environment (CPU, RAM, browser, network, deployment topology) before claiming the 2-second target.

Seed 2,000 objects with a representative mix:
- sticky notes
- rectangles/ellipses
- text
- connectors
- frames

Measure:
- cold initial board load
- warm load
- time to first interactive canvas
- p50/p95 API response
- WebSocket update latency
- frame time during pan/zoom
- memory usage
- update persistence latency

Acceptance target from brief: 2,000-object board loads in under 2 seconds. Specify whether measurement is local LAN or deployed network; report both if possible. Do not claim compliance from a synthetic unit test.

## 11. Reliability and observability
Capture:
- active WebSocket connections
- reconnect attempts/success
- update accept/reject counts
- persistence latency/failures
- Redis publish/receive failures
- board load duration
- snapshot age and compaction duration
- AI job queue depth, duration, retry and failure counts
- permission denials

Use correlation IDs across API, realtime, and AI job logs. Never log tokens or full board content by default.

## 12. Release checklist
- Fresh deployment from README succeeds.
- Migrations run from empty database.
- Health and readiness endpoints work.
- Evaluation flag is off by default and enabled in evaluation deployment.
- All evaluation endpoint tests pass.
- Six-browser collaboration test passes.
- Offline/reconnect test passes.
- Crash recovery and restore tests pass.
- Permission matrix tests pass.
- AI workflows pass and results are undoable.
- 2,000-object benchmark results are recorded.
- Public repository contains setup instructions, architecture, env example, and test commands.
