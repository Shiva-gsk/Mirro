# ADR-0004 — AI job lifecycle, claiming, fallback apply, idempotency, revert

Status: Accepted (rev 5). Validated in spike S3 (`docs/plans/S3-ai-undo-spike.md`).

## Problem
Brief: AI results must land as a normal CRDT edit, synced to everyone, and undoable. A server-applied transaction arrives at the requester as a remote update that their `UndoManager` does not track, so Ctrl+Z would do nothing. We also need exactly-once application despite retries, lost responses, crashed workers, multiple tabs and a closed browser.

## Decision overview
1. The worker produces a validated **proposal** and stores it; it never writes the board.
2. The requester's client **claims** the proposal and applies it as one local, undo-tracked transaction.
3. If nobody claims it in time, the API process **applies it through the gateway** (fallback). The user can **revert** it.
4. Every step is fenced by database compare-and-set transitions, and object IDs are deterministic, so duplicates are impossible even when two paths race.

## Job execution state (`status`)
`queued -> running -> succeeded | failed | cancelled`.
- Worker claims a job (`$w` is a fresh UUID per attempt, never a stable worker name): `UPDATE ai_jobs SET status='running', locked_by=$w, lock_expires_at=now()+30s, attempts=attempts+1 WHERE id=(SELECT id FROM ai_jobs WHERE status='queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`.
- Heartbeat every 10 s extends `lock_expires_at`.
- Sweeper (API process, every 5 s): `running` jobs with expired lock and `attempts < 3` -> `queued`; otherwise `failed(PROVIDER_ERROR)`.
- Completion is fenced: `UPDATE ... SET status='succeeded', proposal=$p, apply_state='pending', completed_at=now() WHERE id=$id AND status='running' AND locked_by=$w`. Zero rows updated -> the worker lost its lease and discards its result.

## Apply state machine (`apply_state`)
`none -> pending -> claimed -> applied` (client path)
`pending | claimed(expired) -> server_applying -> applied` (fallback path)
`applied -> reverted` (revert) · `* -> skipped` (nothing valid to apply) · `* -> failed`

All transitions are single `UPDATE ... WHERE <expected state> RETURNING` statements; the loser of a race gets 0 rows and handles it as "already handled".

### Claim (client)
```sql
UPDATE ai_jobs SET apply_state='claimed', claim_token=gen_random_uuid(),
       claim_expires_at=now()+interval '10 seconds', updated_at=now()
WHERE id=$job AND requested_by=$user AND status='succeeded'
  AND (apply_state='pending' OR (apply_state='claimed' AND claim_expires_at < now()))
RETURNING claim_token, claim_expires_at AS lease_expires_at, proposal;
```
Before returning, re-check board role (owner/editor). The client applies only if >= 3 s of lease remain; otherwise it re-claims or leaves it to the fallback.

### Client apply
Apply only while connected and fully synced, and only if `boardMeta` has no `aiJob:<job_id>` marker. One `ydoc.transact(fn, undoOrigin)` that (0) writes that marker, (a) skips any object ID that already exists in `objects` (including tombstoned ones), (b) creates objects with the proposal's deterministic IDs, (c) applies the proposal's patches only if the current values still match the proposal's `expect` values. Ctrl+Z undoes it in one step; redo restores it.

### Apply marker
`boardMeta["aiJob:<job_id>"] = {via: "client"|"server"}` is written in the **same transaction** as the result, so both travel in one update. The `UndoManager` tracks only `objects`, so Ctrl+Z removes the result and keeps the marker. Markers are write-once: Stage 2 (ADR-0001) rejects changing or removing one.

The marker is needed because undoing a create **removes the map entry** (it does not tombstone it). Without it, an undone client apply whose `applied` report was lost would be applied again by the fallback.

### Applied report (fenced)
`POST /ai/jobs/{id}/applied {claim_token}` -> `UPDATE ... SET apply_state='applied', applied_via='client', applied_at=now() WHERE id=$job AND claim_token=$t AND apply_state='claimed'`. 0 rows: the fallback already took over; respond `200 {already_applied:true}` (not an error).

### Fallback (API process sweeper, every 2 s)
```sql
UPDATE ai_jobs SET apply_state='server_applying', updated_at=now(), claim_token=NULL
WHERE status='succeeded' AND (
      (apply_state='pending' AND completed_at < now() - interval '8 seconds')
   OR (apply_state='claimed' AND claim_expires_at < now())
   OR (apply_state='server_applying' AND updated_at < now() - interval '30 seconds'))
RETURNING *;
```
It then re-checks the requester's role. Inside the board's gateway queue it checks the live doc for the job's marker: if present, it records `apply_state='applied'` and sets `applied_via` from `marker.via` (`client` or `server`) without re-applying. Otherwise it applies the proposal through the gateway as one `origin=ai` transaction (same skip-if-exists and expectation rules), writes the marker in that transaction, and sets `apply_state='applied', applied_via='server'`. If nothing is applicable (all creates exist and all patches are stale/missing), the document and marker are left untouched and the job is marked `apply_state='skipped'`. A crash mid-apply is recovered by the third condition and is safe to re-run because application is idempotent.

### Why duplicates cannot happen
- Object IDs are `UUIDv5(job_id, key)`, computed from the proposal; every applier skips IDs that already exist, including tombstoned ones.
- The apply marker stops a second apply after an undo has removed those IDs.
- Remaining window: the client applies, disconnects before the server receives it, and the fallback applies too. On reconnect Yjs keeps one object per ID (IDs do not duplicate), but edits made to the losing copy are lost and Ctrl+Z may have no effect on the winner; the revert button is then offered. Proposals set `createdAt` to the job's `completed_at` so both copies pass the immutable-field check; `strictBoardObjectDraftSchema` therefore accepts an optional finite `createdAt` on proposal creates (REST create input still strips it).
- `created_object_ids` is derived from the proposal, not from the client's report, so revert never depends on a lost callback.

### Multiple tabs / devices
Both tabs claim; one wins, the other gets `409` and simply sees the objects arrive through sync.

## Job creation idempotency
`Idempotency-Key` header (client sends a UUID per click). Unique `(requested_by, board_id, idempotency_key)`; a repeat returns the existing job (`200`, same body) instead of creating another. Without a key the server does not dedupe.

## Revert (server-applied or on demand)
`POST /ai/jobs/{id}/revert` (owner/editor, requester or board owner): allowed when `apply_state='applied'`. Through the gateway in one transaction:
- tombstone every created ID that is not already tombstoned;
- for patched pre-existing objects (cluster moves), restore the proposal's `undo` values only if every field in that patch's `set` still has the value the apply wrote (the patched fields are untouched since apply); otherwise leave that object's patched fields alone.
A gateway failure aborts before the state update, leaving `apply_state='applied'`. On success set `apply_state='reverted'` and write the `ai_revert` audit row. Repeated calls are no-ops. Client-applied results should be undone with Ctrl+Z; the revert button is offered only for `applied_via='server'` results.

## Cancel
`cancel_requested=true`; the worker aborts between stages and on the LLM call. If the job is already `succeeded` with `apply_state='pending'`, cancel sets `apply_state='skipped'`. Cancel after `claimed` is ignored.

## Permissions
Create, claim, apply, fallback apply and revert all re-check role. Viewer/commenter get 403. A demoted requester's pending job becomes `skipped`.

## Consequences
- Ctrl+Z works for the normal path using standard Yjs.
- Two apply paths (client, fallback) and revert must all be tested, including the races in `testing-strategy.md` §9.
- Columns added to `ai_jobs`: `locked_by`, `lock_expires_at`, `claim_token`, `claim_expires_at`, `applied_via`, `updated_at` (see `data-model.md`).
