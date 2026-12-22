# ADR-0001 — Hybrid mutation model, update validation, commit ordering and recovery

Status: Accepted (rev 5). Rev 5 records spike S1 results (`docs/realtime-protocol.md`): all items marked **[S1]** are now proven by runnable tests, with two protocol amendments — rejection must explicitly close the raw WebSocket with our code before throwing, and the client counts outgoing sync messages in a counting WebSocket `send` wrapper rather than `onOutgoingMessage` alone.

## Context
Offline merge, per-user undo and any Yjs provider need clients to send raw Yjs updates, so a command-only model is not possible. Yjs guarantees convergence, not authorization, well-formedness or rollback. We need (a) a way to accept raw editor updates safely, (b) an order of validate / apply / commit / ack, (c) a durability contract and (d) recovery that does not silently destroy user work.

## 0. Yjs facts this design depends on (checked on yjs 13.6.33; keep as tests)
| # | Fact | Consequence |
|---|---|---|
| F1 | An update that overwrites a map key decodes with `parent = null` and `parentSub = null` | Decoding bytes cannot tell which field or object is written. Semantic validation needs a document (§2, Stage 2) |
| F2 | Writing an "inverse" value after a concurrent edit overwrites that edit | No compensating rollback (§4 O2) |
| F3 | A delete-only update does not advance the state vector | A state-vector clock cannot acknowledge deletes (§5) |
| F4 | If one update is dropped, later updates from the same `clientID` stay pending | After a rejection the client must start a new `Y.Doc` (§6) |
| F5 | Re-using a `(clientID, clock)` for different content makes replicas diverge permanently | A discarded staged update burns its `clientID` (§4 O2) |
| F6 | One object is about 13 structs (2,000 objects = 26,000 structs, 470 KB) | Struct limits are sized from this (§2) |

## 1. Writers
| Writer | Path | Authorization |
|---|---|---|
| Browser owner/editor | Raw Yjs updates over WebSocket | Role at connect + validation (§2) |
| Browser viewer/commenter | WebSocket opened **read-only**; write messages dropped | Role at connect |
| REST eval hooks, AI fallback apply, AI revert, version restore | In-process `MutationGateway` | Role checked per command |

All writers end up in the same in-memory `Y.Doc` per board.

**Invariant.** No unvalidated update is applied to the live document. Nothing is reported as saved before it is committed. Gateway writes are not visible to anyone before they are committed. Editor WebSocket writes are visible to peers before commit, on purpose (latency).

## 2. Validating raw editor updates
Threats for an authorized editor: hostile values (NaN, huge strings) that crash other clients, oversized updates, structures outside the schema, identity forgery, broken invariants and unbounded object creation.

### Stage 0 — connection gate
- `Origin` allowlist; token -> user -> role resolved from DB (cache <= 5 s); non-writers get `readOnly = true` **[S1 proven]**. Read-only Sync Step2/Update messages are dropped by Hocuspocus before apply/broadcast and never fire `onChange`, but they still reach `beforeHandleMessage`; Stage 2 must skip `connection.readOnly` (see `realtime-protocol.md` §3).
- Per-connection limits: <= 100 messages/s sustained (burst 300), awareness <= 30/s, one active connection per (user, board, tab), at most 20 per user.
- Message-type allowlist: sync (step1/step2/update), awareness, query-awareness, auth, close. Client-sent stateless messages are rejected.

### Stage 1 — byte-level limits (no document needed)
In `beforeHandleMessage`, for sync step2 and update payloads. `beforeHandleMessage` receives the full raw WebSocket message envelope (`varString(documentName) + varUint(messageType) + body`), not only the Yjs update; parse the envelope and extract the `varUint8Array` payload after `syncType` (`realtime-protocol.md` §1, S1(b)):
- Incremental: <= `YJS_UPDATE_LIMIT_BYTES` (1 MB), <= 30,000 structs, <= 10,000 delete ranges.
- Sync step2 (offline merge): <= `YJS_SYNC_STEP2_LIMIT_BYTES` (5 MB), <= 200,000 structs, <= 50,000 delete ranges.
- `Y.decodeUpdate` content kinds: only `ContentAny`, `ContentDeleted` and `ContentType` of `Y.Map`. Reject binary, embed, format, doc, `Y.Text`, `Y.Array`, `Y.Xml*`.

### Stage 2 — semantic validation on a shadow document (before the live doc changes)
The realtime module keeps one **shadow** `Y.Doc` per loaded board that receives every update the live doc receives. In the same hook, after Stage 1. Read-only connections skip this (the provider drops their writes, so they must never reach the shadow):
1. Apply the incoming update to the shadow and collect the changed objects and keys with `observeDeep`.
2. Reject if any of these hold:
   - a root other than `objects` / `boardMeta` exists
   - a changed object key is not an ID matching `^[A-Za-z0-9_-]{8,64}$`, or its value is not a `Y.Map`
   - a changed field or style key is not allowlisted, or its value fails `board-schema` (finite and in range, `type` in the enum, `text` <= 20,000 chars, colors `#RRGGBB(AA)`, reference fields match the ID pattern)
   - a required field (`type,x,y,w,h,z`) is missing from a surviving object
   - `id` differs from the key, or `type` / `createdAt` changed on an existing object
   - `boardMeta.schemaVersion` changed, or an `aiJob:*` marker was changed or removed (ADR-0004)
3. If the shadow now has pending structs or delete sets (missing dependencies), do **not** let the update through: it would integrate later without being checked. Close with **4409 `resync`**. This is not a strike; the client keeps its doc, reconnects and sends a complete sync step2.
4. On pass, return from the hook; the provider applies and broadcasts the update.
5. On reject, rebuild the shadow from the live doc (about 30 ms at 2,000 objects) and close with **4400 `rejected:<reason>`**, using the explicit close + throw protocol below. Nothing is applied or relayed. Count `ws_update_rejected{reason}`; 3 rejections per user in 60 s write an audit record and block reconnect for 60 s.

**S1(d) amendment — rejection close protocol.** Throwing in `beforeHandleMessage` blocks the update before apply and clears the connection's queued messages, but Hocuspocus 4.11's own close path only sends a protocol `CLOSE` message containing the reason text: the stock provider reports synthetic code `1000`, leaves the raw WebSocket open, and never delivers our code. Therefore every rejection/close from `beforeHandleMessage` MUST do both:
1. `connection.webSocket.close(code, reason)` — puts our code (`4400` rejected, `4409` resync) and reason on the real WebSocket close frame and closes the socket; reason <= 123 UTF-8 bytes.
2. `const error = new Error(reason); error.code = code; error.reason = reason; throw error;` — clears queued messages (F4) and removes the connection server-side.

S1 proved this delivers code `4400` and the reason to the provider, closes the raw socket, and leaves the live doc/peers untouched (the same mechanism is intended for `4409`; T1.7 covers both codes). The custom WebSocket-server fallback is therefore **not required**: the hook veto works once paired with the explicit close. Client close handling must be idempotent because the stock provider may emit duplicate `onClose`/`onDisconnect` callbacks for a raw close.

Cost: a second copy of each loaded board in memory. Applying one update to the shadow measured about 0.02 ms at 2,000 objects (excluding rule checks).

### Stage 3 — normalizing merge results (after apply)
Some invariants cross objects and can be broken by two individually valid concurrent edits (A sets `a.parentId = b` while B sets `b.parentId = a`). Rejecting these would punish honest users, and offline clients reach the same states locally before the server sees anything. They are normalized, not rejected:
- frame cycles (walk <= 64 parents) -> clear `parentId` on the offending child
- `parentId` not referencing a live frame, `sourceId/targetId` not referencing a live object -> cleared
- object count over `MAX_OBJECTS_PER_BOARD` -> tombstone the newest

Repairs run right after apply as `origin="repair"` transactions, are queued in the **same persist batch** as the update that caused them, never enter a user's undo stack, and are counted in `update_repaired{reason}`. They must be a deterministic function of document state (ties broken by object ID). Peers can receive the update and the repair as two consecutive messages, so Stage 4 must tolerate the intermediate state.

### Stage 4 — client defense
Every reader (renderer, DOM mirror, export, AI input) uses `board-schema.safeRead()`, which clamps numbers, skips invalid objects, breaks frame cycles, ignores dangling references and never throws.

## 3. Role changes and offline
- Role is resolved at connect time and cached <= 5 s with explicit invalidation.
- Role change, member removal and share-link revocation close that user's connections for the board.
- If the new role cannot write, the client runs the recovery flow (§6, download only) and re-syncs read-only. Offline edits are never merged.

## 4. Commit and publication ordering (normative)
Terms: **apply** = change the live doc (which also broadcasts); **commit** = PostgreSQL transaction committed; **ack** = tell the origin it is durable.

**O1 — WebSocket path.** Stage 1 -> Stage 2 -> apply + broadcast -> Stage 3 -> enqueue on the board's persist queue -> batched commit -> saved ack to the origin.

**O2 — Gateway path (REST, restore, revert, AI fallback): commit, then apply.**
1. Resolve role and validate the command.
2. Execute it on the board's **gateway replica** (a `Y.Doc` kept in step with the live doc, with its own `clientID`) and capture the resulting update. The live doc is untouched.
3. Put that update on the same per-board persist queue. FIFO order guarantees that any not-yet-committed WebSocket updates it depends on commit first or in the same transaction.
4. Commit (<= 3 attempts, idempotent via `update_id`).
5. Only then apply the update to the live doc (this is when peers see it) and respond with the object read from the live doc. S1(c) proved that a `Y.applyUpdate` inside `server.hocuspocus.openDirectConnection(boardId, context).transact(...)` broadcasts to all connected clients and fires `onChange` with `transactionOrigin = {source:"local", context}` and `connection = null`; the logger must distinguish this gateway context from WebSocket origins and not double-enqueue the gateway update.

Commands arriving while a gateway commit is in flight are staged together and committed as one group.

On failure there is nothing to undo: **discard the gateway replica, create a new one with a new `clientID` (F5)**, respond `503 PERSISTENCE_UNAVAILABLE` to every command in the group and mark the board `degraded` (per-instance runtime state, not a persisted column). If the outcome of a commit is unknown (connection lost during `COMMIT`), look up `update_id`; if the database cannot be reached, still answer 503, and on recovery apply to the live doc any committed log rows above its high-water mark. A 2xx means committed; a 503 means "not confirmed".

A concurrent WebSocket edit to the same field is concurrent in CRDT terms, so Yjs picks a deterministic winner that is not necessarily the later request. The response reports the converged value.

**O3 — Per-board persist queue.** FIFO, one in-flight batch per board per instance. A batch (<= 50 updates or <= `WS_FLUSH_INTERVAL_MS`) is one transaction:
1. `SELECT last_sequence FROM boards WHERE id = $b FOR UPDATE` — must be the first statement, before dedupe, so concurrent batches (including another process) serialize over dedupe + allocation + insert.
2. drop entries whose `update_id` already exists for the board (and duplicates within the batch, preserving order)
3. `UPDATE boards SET last_sequence = last_sequence + n ... RETURNING last_sequence` with `n` = remaining entries
4. multi-row insert with consecutive sequences

The row lock is held until commit, so **sequence order equals commit order across all instances** and committed sequences are gap-free. Step 2 is required: without it a re-sent update violates the unique `(board_id, update_id)` constraint and the batch fails on every retry. Removing the `FOR UPDATE` lock before dedupe fails S1(f) under two concurrent same-`update_id` batches with that unique-constraint error; with it, the loser waits, sees the committed row, and commits as duplicate-only. A duplicate-only batch must not increment `last_sequence`, insert rows, or publish. For WebSocket updates `update_id` is the SHA-256 of the applied update bytes from `onChange`; `sequence` is `bigint` (string in `node-postgres`) and must be handled exactly (`BigInt`, no floating-point math). S1(f) proved gap-free sequences `1..N` and commit-ordered notifications across two processes.

**O4 — Readers rely on O3.** Compaction and catch-up read `sequence <= max(committed sequence)`; no lower sequence can commit later.

**O5 — Cross-instance (bonus).** Publish to Redis only after commit. The update log is the outbox: each instance also compares `boards.last_sequence` with its high-water mark every 2 s and applies missing rows, so a crash between commit and publish heals without a separate outbox table.

**O6 — Crash semantics.** A crash can lose broadcast-but-uncommitted WebSocket updates (window <= flush interval + commit time). On reconnect, state-vector sync returns them from any client that holds them, so an update is lost only if no client that saw it ever reconnects. Gateway writes have no such window. A single instance needs no outbox: a crash drops every socket, and reconnecting clients sync from the rebuilt document.

**O7 — Do not use** a full-state-on-every-store database extension. Persistence is the append log + snapshots defined here.

## 5. Save acknowledgement
The state-vector clock is not enough (F3), and Hocuspocus's `SyncStatus` reply is sent after **apply**, not after commit, so neither may drive "Saved".
- The server counts the sync step2 and update messages it accepts on each connection (in `beforeHandleMessage` after validation passes; read-only dropped writes and rejected messages are not counted). After the commit that covers message `n`, it sends stateless `{type:"saved", n}` to that connection with `connection.sendStateless(...)` (cumulative, ~4/s). S1(e) proved this reaches only that connection's `onStateless({payload})`; stateless is ephemeral.
- The client counts the same messages as it sends them; the socket is ordered, so the counts agree. Both reset on reconnect.
- **[S1(d2) proven] Counting seam:** `HocuspocusProvider`'s `outgoingMessage` event exposes `UpdateMessage` bytes (`type 0`, description `"A document update"`), but Sync Step2 replies are sent as generic `OutgoingMessage` whose emitted object has no type/description and an empty `toUint8Array()`. Count at the wire by wrapping the provider's WebSocket polyfill and overriding `send(data)`: parse the envelope header and count `messageType === 0 && syncType in {1,2}` (step2/update), excluding step1, awareness, auth, and other messages.
- **Saved** = connected, sync complete and `ackedN >= sentN`. **Saving** otherwise; **Offline** when disconnected. A lost ack is superseded by the next.

## 6. Client recovery (no silent loss)
A server rejection (4400) or loss of write access means the local doc is ahead of the shared doc and cannot be merged (F4).
1. While editing, the client keeps a **journal** in IndexedDB of intent since the last saved ack: `{objectId, op: create|patch|delete, before, after}` per field.
2. On rejection or demotion it first saves a recovery copy (journal plus the affected objects as JSON), and only then deletes the board's local doc.
3. It starts a **new** `Y.Doc` (new `clientID`) and syncs from the server. Other tabs on the same board do the same.
4. A banner says how many changes were not saved and offers **Download**.
5. **Reapply** (editors only, after the core is done): re-run journal entries as new operations. Creates keep their ID and are skipped if it exists; a patch applies only if the current value equals `before`; a delete applies only if the object is unchanged. Each entry is validated first, and skipped entries are listed. Raw update bytes are never replayed.

A close with 4409 is not a rejection: keep the doc and reconnect. S1(d) proved the `4400` explicit `connection.webSocket.close(code, reason)` + throw protocol (§2 Stage 2), that `error.code` does not reach the client without it, and that the provider may emit duplicate close callbacks on raw socket close; `4409` uses the same protocol (T1.7 tests both) and client recovery handlers must be idempotent per session generation.

## 7. Durability contract
- D1: Gateway responses and gateway broadcasts happen only after commit (O2).
- D2: A client shows Saved only after commit (§5). Unsaved edits stay in the live doc and IndexedDB and are re-sent after reconnect.
- D3: `sequence` is allocated inside the commit transaction (O3).
- D4: Cold start rebuilds from the latest snapshot plus `board_updates` with `sequence > covered_sequence`.
- D5: Compaction reads from the database, never from one instance's memory.
- Redis is never part of durability.

S1(f) note: the spike uses `pg_notify` only as test instrumentation to observe commit order; it is not a durability mechanism or the production cross-instance path. Production O5 still publishes to Redis after commit and heals via `boards.last_sequence`.

## 8. Failure matrix
| Failure | Behavior |
|---|---|
| DB unavailable | WebSocket: updates stay queued and clients show Saving. Above 10 MB queued per board, close writers with 1013 (they keep their docs). Gateway: 503, staged update discarded. `/readyz` fails after 10 s |
| Crash after broadcast, before commit | See O6 |
| Crash after gateway commit, before apply/response | Rebuild from DB includes the write. A client that retries with the same `Idempotency-Key` gets no duplicate |
| Crash after commit, before ack | Client re-sends; dedupe in O3 |
| Flush failure for one board | Retry with backoff (100 ms -> 5 s); metric `flush_failures`; board `degraded` after 10 s |
| Instance restart | Rebuild from DB; clients reconnect with backoff and resync. Never run two core instances at once in production (no overlapping deploys); S1/CI may run two processes for the sequence test |
| Hostile update | Stages 1 and 2 reject; Stage 3 normalizes; Stage 4 tolerates |

## Consequences
- Editors keep Yjs merge, offline and undo. Invalid single updates never reach peers; only merge-emergent states are repaired after the fact.
- Peers may briefly see non-durable WebSocket data; the origin never over-reports durability.
- Required tests: `testing-strategy.md` §5 and §7. S1 spike contract tests: `tests/spikes/s1/` via `pnpm test:spike-s1` (results in `docs/realtime-protocol.md`).
