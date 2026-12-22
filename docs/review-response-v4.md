# Review response (v3 -> v4)

The review was written from a summary of the protocol, not from the v3 files. Each point below was checked against the docs.

## Review points
| # | Point | Verdict | Change |
|---|---|---|---|
| 1 | Repair after broadcast exposes invalid state | Accepted for single-update violations. Not fully possible for cross-object rules: concurrent valid edits create cycles, including on offline clients | Shadow-doc validation before apply; cycles/dangling refs normalized after, readers tolerate (ADR-0001 §2) |
| 2 | Inverse edit can overwrite concurrent work | Accepted; reproduced | Stage, commit, then apply; no inverse (O2). WebSocket path stays optimistic to keep latency |
| 3 | Sequence + insert in one transaction; add an outbox | Already one transaction. Separate outbox declined: the update log serves that role; one instance resyncs on reconnect | 2 s high-water check for the two-instance bonus (O5) |
| 4 | Discarding the local doc loses unsaved edits | Accepted. A fresh doc is still required, because later updates depend on the rejected one | Recovery copy, then fresh doc; optional Reapply (§6) |
| 5 | Deterministic AI IDs: retry vs new run | Already satisfied (`UUIDv5(job_id, key)`) | None for this; see finding D |
| 6 | Fence every AI transition | Mostly present. CRDT writes cannot be fenced by the database | Per-attempt worker lease ID; apply marker |
| 7 | Verify snapshots before pruning | Accepted | Verification step before retention |

## Found while checking (not in the review)
| # | Problem in v3 | Effect | Fix |
|---|---|---|---|
| A | Stage 1 required `parentSub` non-null and validated values by key, but overwrites decode with neither | Every move or text edit rejected | Validate on a shadow doc |
| B | Save ack compared state-vector clocks | Delete-only changes (e.g. undo of a create) show Saved before commit | Per-connection committed-message count |
| C | 5,000-struct limit (about 385 new objects) | Large paste or offline merge rejected, then local data discarded | 30,000 incremental / 200,000 sync step2 |
| D | "Undone AI results are never re-applied": undo removes the map entry | Fallback could re-create an undone result | `aiJob:<id>` marker outside undo scope |
| E | Re-sent update hits unique `update_id` after sequences are reserved | Batch fails on every retry | Dedupe under the row lock first |
| F | (Would arise with staged persistence) reusing the gateway `clientID` after a discarded update | Server and peers diverge permanently | New `clientID` after any failure |

A (decode), B (state vector), D (undo), F and point 2 were reproduced on yjs 13.6.33 with small scripts, as were the struct counts behind C. E follows from the schema and was not run against PostgreSQL. The `beforeHandleMessage` and `SyncStatus` behaviour was read from `@hocuspocus/server` 4.11.0 source, not run. **The revised design has not been implemented; spike S1 still has to prove it.**

## One cost to accept
The shadow doc roughly doubles memory per loaded board. Measure it in S2 before sizing the host.
