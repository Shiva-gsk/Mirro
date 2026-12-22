# Mirro — CRDT and Realtime Design (v4)

Normative for web, backend and AI. Read with ADR-0001, ADR-0004, ADR-0005.

## 1. Canonical Y.Doc
One `Y.Doc` per board.

```text
Y.Doc
├── objects:   Y.Map<Y.Map>   key = object id
└── boardMeta: Y.Map          { schemaVersion: number, "aiJob:<uuid>": {via}, ... }
```

Comments, notifications and AI jobs are database resources, not Yjs state.

## 2. Object fields (each a separate key in the object's Y.Map)
- `id` (immutable, equals map key)
- `type`: sticky | rect | ellipse | text | connector | frame
- `x`, `y`, `w`, `h`: finite numbers, world coordinates
- `z`: number (fractional ordering; higher = in front). New objects get `max(z)+1`. Ties break by `id`.
- `text`: string, last-writer-wins, max 20,000 chars
- `style`: nested `Y.Map` of allowlisted keys: `fill, stroke, strokeWidth, fontSize, fontFamily, textColor, cornerRadius, endArrow`
- `parentId`: optional frame id
- `sourceId`, `targetId`, `sourceAnchor`, `targetAnchor`: connector endpoints (optional)
- `deleted`: boolean, `deletedAt`: number (tombstone, ADR-0005)
- `createdBy`, `createdAt`: advisory metadata (forgeable on the WebSocket path; never used for authorization)

Removed from v1: `updatedAt`, `updatedBy` (bloat, forgeable, extra conflicts), top-level `schemaVersion`.

Never store renderer state, selection, hover, or cursors in object data.

## 3. Object semantics

### Geometry
- Coordinates are world units; the viewport transform is client-only.
- Non-connector `w`,`h` in (0, 100000]; `x`,`y` in [-1,000,000, 1,000,000].
- **Connector:** `x,y` is the start point; `w,h` is the **signed** delta to the end point (may be negative or zero, range ±100000). A connector with no `sourceId`/`targetId` is a free line from (x,y) to (x+w,y+h). When endpoints are set, the renderer draws between anchored objects and the stored `x,y,w,h` is the last known fallback.
- Defaults when omitted on create: sticky 200×120, rect 160×100, ellipse 160×100, text 200×40, frame 400×300, connector w=100,h=0. `text` defaults to `""`.

### Frames
- Children reference `parentId`; coordinates stay absolute and objects stay in the top-level map.
- Moving a frame: the client patches the frame and its children in one transaction.
- Cycles are invalid (repaired by clearing `parentId` on the offending child).
- Deleting a frame unparents children.

### Connectors
- Deleting an endpoint leaves the connector dangling at its last known coordinates. Connectors are never silently deleted.

### Deletion
See ADR-0005 (tombstones, delete wins).

## 4. MutationGateway
Used by REST, AI fallback, revert, and restore. Browser WebSocket edits do not use it (ADR-0001).

Commands: `object.create`, `object.patch`, `object.delete`, `object.restore`, `objects.batchCreate`, `objects.batchPatch`, `objects.batchDelete`.

Each command carries `boardId`, a server-derived principal, `requestId` (idempotency), `origin` (`user|ai|restore|eval`) and a validated payload.

Steps: resolve role -> validate against `board-schema` -> execute on the gateway replica and capture the update -> commit to PostgreSQL with retry -> apply to the live doc (this is when peers receive it) -> return the canonical result. If the commit fails, discard the replica and return 503; there is no inverse edit (ADR-0001 O2). Ordering rules O1–O7 are in ADR-0001. `PATCH` on a missing or tombstoned object returns 404 and never creates it; `delete` is idempotent (tombstoned -> 204, unknown -> 404).

## 5. Role permissions

| Operation | Owner | Editor | Commenter | Viewer |
|---|---:|---:|---:|---:|
| Read board | yes | yes | yes | yes |
| Create/patch/delete objects (REST or WS) | yes | yes | no | no |
| Comment, mention | yes | yes | yes | no |
| Create AI jobs | yes | yes | no | no |
| Restore version, create manual version | yes | yes | no | no |
| Manage members/share links | yes | no | no | no |
| Delete board | yes | no | no | no |

## 6. Browser persistence and offline
- `y-indexeddb` persists the local doc per board.
- Reconnect: re-authenticate -> re-resolve role -> state-vector sync.
- Editor: local offline edits merge normally and are acknowledged as saved after the server flush ack.
- Non-writer after reconnect, or a 4400 rejection: save a recovery copy, then start a fresh doc and re-sync (ADR-0001 §6).
- Reconnect uses exponential backoff with jitter.

## 7. Presence
- Awareness carries user id, display name, color, cursor world position, bounded selected IDs, optional tool.
- The server stamps/overwrites `user` fields from the authenticated connection (best effort).
- Cursor updates throttled to ~20 Hz client-side and rate-limited server-side. Never persisted. Cleared on disconnect/timeout.

## 8. Undo and redo
- One `Y.UndoManager` per client over `objects`, tracking only the local-user origin.
- Remote transactions are not tracked. Drag and resize are one logical transaction (on pointer-up, or merged with `captureTimeout`).
- AI results applied by the client under ADR-0004 are tracked and undoable in one step. Server-fallback AI results use the revert endpoint.
- Test undo after intervening remote edits.

## 9. Persistence and compaction
Tables: `board_updates`, `board_snapshots`, `board_versions` (see `data-model.md`).

Compaction (per-board lock):
1. Load latest snapshot + updates up to sequence N from the database.
2. Encode full state.
3. Insert the snapshot with `covered_sequence = N`, gzip-compressed, with `raw_bytes` and a hash of the uncompressed state; commit.
4. Verify: read the row back, decompress, check the hash, decode into a fresh doc and compare its state vector and canonical objects with the source.
5. Only if verification passes, apply retention (below): prune older snapshots and log rows.
6. Create an auto-checkpoint version when due (ADR-0005).

Trigger: every 200 updates or 30 s of idle after any write. Goal: cold load = one snapshot read + a short tail.

Retention and compression policy: see `data-model.md` §10 (keep 3 snapshots; keep a 1,000-update tail; 50 auto versions; gzip blobs). Compaction and retention read only committed rows and rely on commit order = sequence order (ADR-0001 O3/O4).

## 10. Version history and restore
See ADR-0005.

## 11. Conflict semantics

| Concurrent operation | Behaviour |
|---|---|
| Create different IDs | Both survive |
| Patch different properties | Both survive |
| Patch same scalar property (including `text`) | Deterministic Yjs winner |
| Delete same object | Deleted |
| Delete vs stale patch | Deleted (tombstone) |
| Move same object concurrently | Deterministic winner |
| Concurrent frame parent changes | Cycles normalized by server after merge; readers tolerate them (ADR-0001 Stage 3/4) |

"No lost edits" in the acceptance test means no lost objects and no lost independent field edits.

## 12. Required tests
See `testing-strategy.md` for the full list. Core: concurrent create from 6–10 clients, independent and same-field patches, delete vs patch, offline edit + reload + reconnect, role change while connected, read-only connection write attempt, crash recovery, compaction during writes, restore while connected, undo with remote and AI edits.
