# ADR-0005 — Deletion tombstones, versions and restore

Status: Accepted.

## Deletion
- Deleting an object sets `deleted = true` (and `deletedAt`) on the object's Y.Map. The map entry is **not** removed.
- Readers (canvas, `GET /objects`, export) filter out `deleted` objects.
- Delete wins: concurrent field patches cannot clear `deleted`. Only `object.restore`, a user's own Undo, or version restore sets `deleted = false`.
- REST `PATCH` on a deleted object returns 404 and never recreates it.
- New objects always receive new IDs. Restore and Undo may reinstate an existing ID.
- Deleting a frame unparents its children (`parentId` cleared) in the same transaction.
- Tombstone purge is out of scope for the first release.

## Versions
- A version stores its **own full Yjs state blob** (`encodeStateAsUpdate`) in `board_versions.state`. It does not depend on retained update rows or on `Y.snapshot` (which requires GC off).
- Auto checkpoints: created at compaction when >= 5 minutes of activity or >= 500 updates since the last one. Retention: last 50 auto checkpoints + all manual + all pre-restore versions.
- Manual versions: `POST /api/boards/{id}/versions {label}`.

## Restore
1. Owner/editor only; explicit confirmation required.
2. Create a `kind=restore_backup` version of the current state first (so restore is itself reversible).
3. Decode the target version into a temporary Y.Doc.
4. Compute a diff against the live doc per object ID:
   - in version, missing or deleted in live -> create/undelete with version values
   - in live, not in version -> tombstone
   - in both with differing fields -> patch those fields
5. Apply as **one** gateway transaction (`origin=restore`), persist, broadcast.
6. Write an audit record.
Never replace the live Y.Doc with old bytes while clients are connected.

## Preview
`GET /api/boards/{id}/versions/{vid}/objects` returns the version's object list as JSON for a read-only preview in the UI.
