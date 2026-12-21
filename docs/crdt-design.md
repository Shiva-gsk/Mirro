# Mirro — CRDT and Realtime Design

## 1. Purpose

Define how board state is represented, mutated, synchronized, persisted, restored, and authorized. This document is normative for browser, API, realtime, and AI implementations.

## 2. Canonical Yjs document

Use one `Y.Doc` per board.

```text
Y.Doc
├── objects: Y.Map<Y.Map>
├── boardMeta: Y.Map
└── schemaVersion: number
```

Comments, notifications, and AI job status are initially API/database resources, not canvas object state. If comments later need realtime updates, define a separate Yjs shared type and ADR.

Each object is a nested `Y.Map` keyed by stable object ID. Store scalar properties separately so concurrent edits to different properties can merge without replacing a whole object.

Canonical object fields:
- `id`: immutable string
- `type`: sticky | rect | ellipse | text | connector | frame
- `x`, `y`, `w`, `h`: finite numbers in world coordinates
- `text`: optional bounded string
- `style`: validated object of supported style properties
- `parentId`: optional frame ID
- `sourceId`, `targetId`: connector endpoint references
- `createdBy`, `createdAt`, `updatedBy`, `updatedAt`
- `version`: schema version if needed

Do not store renderer-only fields, hover state, selection handles, or cursor positions in durable object data.

## 3. Object semantics

### Identity
- Generate IDs on the client using a collision-resistant UUID, or on the server for server-created objects.
- IDs are immutable and never reused.
- Map key must equal object `id`.

### Coordinates
- Use world coordinates independent of viewport zoom and pan.
- `x`, `y`, `w`, `h` must be finite and within documented safety bounds.
- Width and height must be positive except where a connector representation explicitly permits zero-sized bounds.

### Connectors
- Store endpoint object IDs and anchor descriptors where possible.
- Store fallback endpoint coordinates for dangling connectors.
- When an endpoint object moves, renderer recomputes the visible line.
- Define deletion policy: when an endpoint is deleted, connector becomes dangling and retains last known endpoint coordinates. Do not silently delete unrelated connectors.

### Frames
- Frames own objects through `parentId`; objects remain in the top-level `objects` map.
- Prevent parent cycles.
- Deleting a frame must either unparent children or delete them according to an explicit user action. Default: unparent children to preserve content.

### Deletion
Yjs map deletion is convergent, but application-level delete/edit semantics need care. Use a tombstone field or deletion command if audit/history requires it. Default product rule: delete wins for the object identity; later stale property edits must not recreate it. Recreating visually similar content creates a new ID.

## 4. Mutation gateway

All board writes must pass through a shared server-side mutation gateway.

Commands:
- `object.create`
- `object.patch`
- `object.delete`
- `object.restore`
- `objects.batchCreate`
- `objects.batchPatch`
- `objects.batchDelete`

Each command contains:
- `boardId`
- authenticated principal (derived server-side, never trusted from payload)
- `requestId` for idempotency
- `origin`: user | ai | restore | eval
- validated payload
- optional expected object revision / board checkpoint

Gateway responsibilities:
1. Authenticate caller/service.
2. Resolve current membership and role.
3. Validate command and object schema.
4. Enforce object-level constraints.
5. Apply one Yjs transaction with a tagged origin.
6. Persist the generated update according to durability policy.
7. Publish update to other realtime instances.
8. Return canonical result.

The browser may optimistically apply a local Yjs update, but server acceptance must still enforce authorization. Do not blindly trust arbitrary client raw updates for protected operations. Use a command-based mutation protocol or a robust validation strategy that can identify and reject unauthorized changes.

## 5. Role permissions

| Operation | Owner | Editor | Commenter | Viewer |
|---|---:|---:|---:|---:|
| Read board | yes | yes | yes | yes |
| Create/patch/delete objects | yes | yes | no | no |
| Comment | yes | yes | yes | no |
| Mention | yes | yes | yes | no |
| Manage members/share links | yes | no | no | no |
| Delete board | yes | no | no | no |

Role must be checked on every server mutation, not only at connection time. Permission changes must invalidate or update existing sessions.

## 6. Browser local persistence and offline

Use `y-indexeddb` (or equivalent supported Yjs IndexedDB provider) to persist the local document.

Reconnect procedure:
1. Re-authenticate and re-check role.
2. Re-establish WebSocket.
3. Exchange Yjs state vectors and missing updates.
4. Merge local offline updates with server state.
5. Submit locally originated pending changes through the authorized mutation path.
6. Mark changes acknowledged only after server durability acknowledgement.

Do not assume a raw Yjs sync exchange is sufficient for role enforcement. Offline writes from a user whose role was revoked must not be accepted after reconnect.

If a revoked user's local state contains unauthorized changes, preserve the local copy for user-visible recovery/export if desired, but do not apply those changes to the shared board.

## 7. Presence

Use Yjs Awareness for:
- user ID and display name (server-verified identity)
- cursor world position
- selected object IDs (bounded list)
- current tool (optional)

Presence is ephemeral:
- no PostgreSQL persistence;
- rate-limit/throttle cursor updates;
- clear presence on disconnect/timeout;
- do not treat presence as an authorization signal.

Never trust a client-supplied display name or role without server resolution.

## 8. Undo and redo

Use Yjs `UndoManager` with tracked origins and per-user transaction scopes.
- Each user's local transactions should be undoable by that user.
- Remote transactions must not enter another user's undo stack.
- AI transactions should have a distinct origin and be undoable by the initiating user where product semantics permit.
- Group drag/resize into a logical transaction; avoid one undo entry per pointer sample.
- Undo must not erase unrelated remote changes.
- Test undo after intervening remote edits.

If the client-side UndoManager cannot reliably undo server-applied AI transactions across clients, define the initiating user's undo scope and implement a compensating CRDT transaction rather than manipulating historical document bytes.

## 9. Persistence and compaction

Tables:
- `board_updates(board_id, update_id, sequence, payload, created_at, origin)`
- `board_snapshots(board_id, snapshot_id, covered_sequence, state, created_at)`
- `board_versions(board_id, version_id, snapshot_id or update_sequence, label, created_by, created_at)`

Use a monotonically increasing per-board sequence allocated transactionally. Wall-clock timestamps are metadata, not ordering authority.

Compaction:
1. Acquire per-board compaction lock.
2. Load a consistent state through sequence N.
3. Encode full Yjs state.
4. Insert snapshot with `covered_sequence=N`.
5. Commit snapshot.
6. Only after successful commit, mark earlier updates eligible for retention/deletion.
7. Keep enough update data for version history and recovery policy.

Concurrent updates after N remain in the log and are replayed after the snapshot.

## 10. Version history and restore

A version is an immutable reference to a snapshot/checkpoint plus metadata.

Restore must:
1. Check owner/editor permission.
2. Load selected historical state.
3. Compare it with current state.
4. Build a validated restore proposal.
5. Apply a new Yjs transaction against current document.
6. Persist and broadcast it.
7. Record who restored which version and when.

Never replace the live Y.Doc with old serialized bytes while clients are connected. Define whether restore is whole-board or selected-object restore. Initial implementation: whole-board restore through a generated compensating transaction, with explicit confirmation and a restore audit record.

## 11. Conflict semantics

| Concurrent operation | Expected behaviour |
|---|---|
| Create different IDs | Both survive |
| Patch different properties | Both survive |
| Patch same scalar property | Deterministic Yjs winner; UI may show latest merged value |
| Delete same object | Remains deleted |
| Delete vs stale patch | Delete wins; stale patch cannot resurrect |
| Move same object concurrently | Deterministic scalar resolution; no guarantee of semantic averaging |
| Concurrent frame parent changes | Validate cycles; reject invalid resulting command |

Convergence is mandatory. Semantic conflict resolution beyond deterministic convergence is a product decision and must be tested.

## 12. Multi-instance propagation

After durable acceptance:
- Publish update to Redis channel scoped by board.
- Include unique update ID and origin instance ID.
- Other instances deduplicate and apply update.
- Other instances broadcast to their local clients.
- Prevent publisher echo.
- Redis loss triggers client/server resync from durable state.

Do not rely on Redis Pub/Sub for replay or recovery.

## 13. Required tests

- Concurrent create from 10 clients; no lost objects.
- Concurrent independent property patches.
- Same-property conflict convergence.
- Delete-vs-patch and delete-vs-offline-edit.
- Offline edit, browser reload, reconnect, merge.
- Role revoked while WebSocket remains open.
- Viewer/commenter raw mutation attempt.
- Process crash after durable commit and before broadcast.
- Redis interruption and resynchronization.
- Snapshot compaction concurrent with writes.
- Restore while clients are connected.
- Undo/redo with remote and AI-originated edits.
