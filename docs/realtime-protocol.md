# Mirro Realtime Protocol (Hocuspocus 4.11 contract)

- **Status:** S1 spike output; normative for T1.2/T1.7/T1.8 implementation. Amends ADR-0001 (rev 5).
- **Verified against:** `@hocuspocus/server@4.11.0`, `@hocuspocus/provider@4.11.0`, `yjs@13.6.33`, `y-protocols@1.0.7`, `ws@8.23.4`.
- **Runnable evidence:** `tests/spikes/s1/realtime.test.mjs` (7 tests) and `tests/spikes/s1/persist-queue.test.mjs` (5 tests), run by `pnpm test:spike-s1`.
- **Production modules:** none here; T1.2/T1.7/T1.8 port only the proven seams. Do not import from `tests/spikes/s1/`.

## 1. Wire envelope

`beforeHandleMessage({ update })` receives the complete raw WebSocket message bytes, not just a Yjs update. The envelope is:

```
varString(documentName) + varUint(messageType) + body
```

For `messageType = 0` (Sync), the body starts with `varUint(syncType)`:

| `syncType` | Meaning | Payload after `syncType` |
|---|---|---|
| 0 | Sync step 1 (state vector) | `varUint8Array(stateVector)` |
| 1 | Sync step 2 (offline merge / full diff) | `varUint8Array(yjsUpdate)` |
| 2 | Incremental update | `varUint8Array(yjsUpdate)` |

Other message types in the Hocuspocus 4.11 wire enum (`tests/spikes/s1/helpers.mjs`): `1` Awareness, `2` Auth, `3` QueryAwareness, `4` SyncReply, `5` Stateless, `6` BroadcastStateless, `7` Close, `8` SyncStatus, `9` Ping, `10` Pong. Stage 0 must enforce the ADR-0001 §2 allowlist on this header; client-sent stateless (`5`) is rejected.

Proven by S1(b): for an incremental client transaction, the `varUint8Array` payload extracted from the raw message in `beforeHandleMessage` is byte-for-byte equal to the `update` passed to `onChange`, while the raw envelope is longer (document name, message type, sync type, length prefix).

## 2. Server hooks and order

### Stage 0 — connect/auth
`onAuthenticate({ token, connectionConfig })` resolves the role and sets `connectionConfig.readOnly = true` for viewer/commenter, false for owner/editor. The returned object is available as `connection.context` in every later hook.

### Stage 1/2 — `beforeHandleMessage({ connection, update })`
- Runs before `MessageReceiver.apply` for **every** inbound message, including messages from read-only connections.
- Parse the envelope; reject unknown/disallowed message types and client-sent stateless.
- Read-only connections: return immediately without running Stage 1/2 shadow validation. Hocuspocus itself drops their SyncStep2/Update bodies in `readSyncMessage` (the live document is unchanged and no `onChange` fires), but the messages still reach this hook (S1(a)). Never apply read-only messages to the shadow document.
- Editor Sync Step2 / Update: run Stage 1 byte/struct/content checks on the extracted Yjs payload and Stage 2 shadow-document validation. On pass, return; Hocuspocus applies, broadcasts, and emits `onChange`.
- On reject, see §4: close the WebSocket explicitly, then throw `{ code, reason }`. Throwing aborts apply and clears the connection's queued messages.

### Stage 3/4 — `onChange({ document, update, transactionOrigin, connection })`
- Fires once per applied Yjs document update (one per transaction), with the exact applied update bytes. Awareness changes do **not** fire it (S1(b)).
- `transactionOrigin` identifies the writer:
  - Editor WebSocket: `{ source: "connection", connection }`; `connection.socketId` identifies the connection.
  - Server-local transaction (`openDirectConnection().transact`, incl. gateway apply and repair): `{ source: "local", context, skipStoreHooks? }`; `connection` is null (S1(c)).
  - `origin.source === "redis"` skips the store hooks (`onStoreDocument`/debounce; not used by Mirro writes; `onChange` still fires). Do not use it for Mirro gateway or repair writes.
- Use the `update` bytes to enqueue the persist-log entry (`update_id = SHA-256(update)` for WebSocket updates). Apply/broadcast has already happened at this point; this hook is for logging/queueing, not vetoing. Veto belongs in `beforeHandleMessage`.
- The `onChange` payload is not a replacement for the `beforeHandleMessage` rejection path; both stages are required.

### Gateway path (ADR-0001 O2)
The gateway executes a command on the per-board replica doc, captures the resulting update, enqueues it on the board's persist queue, commits, and only then applies the captured update to the live document. Applying through:
```js
const direct = await server.hocuspocus.openDirectConnection(boardId, { kind: "gateway", ... });
await direct.transact((liveDoc) => {
  Y.applyUpdate(liveDoc, capturedUpdate, "gateway");
});
await direct.disconnect();
```
broadcasts to every connected client. `onChange` fires with `transactionOrigin.source === "local"` and the context passed to `openDirectConnection`, so the logger must map local context to the gateway origin/actor and not double-enqueue the already-queued gateway update (use context flag/idempotent `update_id`).

### Persistence/stateless ack — `connection.sendStateless(payload)`
- `connection.sendStateless(JSON.stringify({ type: "saved", n }))` delivers exactly one server→client stateless message to that connection; the provider invokes `onStateless({ payload })` (S1(e)).
- It is ephemeral and never persisted; `document.broadcastStateless` reaches all connections (only use for non-durability notices, not saved acks).
- Client-sent stateless must be rejected by Stage 0.

## 3. Read-only connections

S1(a) proof:
- Viewer/commenter connection with `readOnly = true` that connects with offline content (SyncStep2) and then edits live (Update): both messages reach `beforeHandleMessage` with `connection.readOnly === true`, but neither changes the live document, neither triggers `onChange`, and no editor peer sees them.
- The editor's subsequent update is still received and applied by the read-only client.
- Consequence: Stage 2 must skip `connection.readOnly` connections; otherwise the shadow doc would diverge from the live doc. Stage 0 rate/message-type checks may still run.

## 4. Rejection and close semantics (normative)

S1(d) found a Hocuspocus 4.11 mismatch with the original ADR wording: throwing in `beforeHandleMessage` blocks the update before apply and clears queued messages, but `Connection.close` only sends the protocol `CLOSE` message containing `error.reason`; `error.code` is not transmitted. The stock provider then:
- reports `onClose` event `{ code: 1000, reason }` (code hardcoded in the provider's protocol-CLOSE handler),
- leaves the underlying WebSocket **open** (no raw close frame, no socket cleanup), and
- does not call `onChange` for the rejected or queued messages.

Required rejection protocol in `beforeHandleMessage`:
```js
// 1. nothing was applied; rebuild shadow if Stage 2 mutated it before failing
// 2. close the real socket with our code and reason (reason <= 123 UTF-8 bytes)
connection.webSocket.close(code, reason);
// 3. throw so Hocuspocus removes the connection and clears its queued messages
const error = new Error(reason);
error.code = code;
error.reason = reason;
throw error;
```
- Rejected update: `code = 4400`, `reason = "rejected:<short-reason>"` (ADR-0001 §2 Stage 2) — proven by S1(d).
- Missing dependencies: `code = 4409`, `reason = "resync"`; not a strike; client keeps doc and reconnects with a full sync step2. The same explicit close + throw mechanism applies; T1.7 tests both codes.
- With the explicit close, the raw socket receives the close frame with `{ code: 4400, reason: "rejected:test" }`, the provider close and disconnect events observe 4400 and the reason, the socket reaches `CLOSED`, no protocol-1000 event appears, and the server connection count drops (S1(d) explicit test).
- Do not rely on the `error.code` reaching the client: Hocuspocus only puts `error.reason` into the protocol `CLOSE` message, and drops `error.code`. The explicit `connection.webSocket.close(code, reason)` is the code-bearing channel; the throw is still required for queue clearing/server cleanup.
- Provider client caveat: on a raw WebSocket close the provider may emit duplicate `onClose` and `onDisconnect` callbacks (observed twice in 4.11.0) because it wires close handling in both the socket manager and provider. Client close handling must be idempotent (e.g., guard on connection/session generation) and distinguish 4400 vs 4409 vs ordinary disconnect.
- After 4400 the client must not reuse the Y.Doc (ADR-0001 F4): save recovery copy, create a new Y.Doc, reconnect.

## 5. Save acknowledgement counting

ADR-0001 §5 requires the client and server to count the same messages: accepted Sync Step2 and Update messages. S1(d2) finding:
- `HocuspocusProvider` emits `outgoingMessage` for every `provider.send`. Typed `UpdateMessage` events expose `type = 0`, `description = "A document update"`, and parseable bytes via `message.toUint8Array()`.
- However, Sync Step2 replies are sent as generic `OutgoingMessage`; the emitted object has `type === undefined`, `description === undefined`, and an **empty** `toUint8Array()` (the bytes stay inside the private `MessageSender`). Counting Sync Step2 from `outgoingMessage` alone is therefore not possible.
- Proven counting seam: wrap the WebSocket polyfill passed to the provider and count outgoing wire messages in `send(data)`:
```js
class CountingWebSocket extends WebSocketPolyfillBase {
  send(data, ...rest) {
    const header = parseEnvelopeHeader(data); // varString name + varUint type + varUint syncType
    if (header.messageType === 0 && (header.syncType === 1 || header.syncType === 2)) {
      // count one outgoing sync message (step2 or update)
    }
    return super.send(data, ...rest);
  }
}
```
  Verified in Node (`ws` subclass), passed as `WebSocketPolyfill`. S4 verified browser parity with a browser `class extends WebSocket` and `ArrayBuffer` frames in real Chromium; production `packages/crdt-client` parity is still T1.2/T1.7 work. S1(d2) proves the wire wrapper sees Sync Step1 (not counted), Sync Step2 (counted, from offline content during handshake), and Sync Update (counted, one per document transaction without batching). If provider batching (`flushDelay`) is enabled, one merged UpdateMessage is still one counted wire message; server counts the resulting single update message as one.
- Client resets `sentN` and `ackedN` on every reconnect, matching the server's per-connection counter; socket ordering keeps the two counters aligned. After reconnect, the new connection's Sync Step2 carries local/offline state and must be acked before the client clears its journal (S4). Do not compare a session-wide client counter with the server's per-connection `n` without mapping through the socket's send base. `saved` ack `{type:"saved", n}` is cumulative and supersedes lost acks.
- Server increments per-connection accepted count only for Sync Step2/Update messages that pass validation and are applied; read-only dropped writes are not counted. After the commit covering message `n` (same persist batch), send `connection.sendStateless('{"type":"saved","n":<n>}')` to that connection if it is still connected; throttle cumulative acks to ~4/s. A lost ack is superseded by the next.
- UI: **Saved** = connected + sync complete + `ackedN >= sentN`; **Saving** otherwise; **Offline** when disconnected.

## 6. Per-board persist queue and sequence allocation

S1(f) verified on PostgreSQL 16 against `infra/migrations/001_initial.sql` (`boards`, `board_updates`) with two separate Node processes writing one board.

In-process queue (`BoardPersistQueue` in the spike):
- FIFO per board; one in-flight batch per board per instance; batch up to 50 updates or the flush interval; new enqueues during an in-flight batch stay queued (no per-pointer persist).
- `enqueue(entry)` with `{ updateId, payload, origin, actorId? }`; duplicate `updateId` within a batch or already committed is dropped without advancing sequences.

`commitBatch(pool, boardId, entries)` runs one transaction:

```sql
BEGIN;

-- 1. Serialize this board across all processes BEFORE dedupe/read.
SELECT last_sequence FROM boards WHERE id = $1 FOR UPDATE;

-- 2. Drop update_ids already present (and duplicates within the batch), preserving order.
SELECT update_id FROM board_updates WHERE board_id = $1 AND update_id = ANY($2::text[]);

-- 3. If remaining (n) > 0: allocate consecutive sequences.
UPDATE boards
SET last_sequence = last_sequence + $2, updated_at = now()
WHERE id = $1
RETURNING last_sequence;

-- 4. Multi-row insert; sequences are RETURNING.last_sequence - n + 1 ... RETURNING.last_sequence.
INSERT INTO board_updates (board_id, update_id, sequence, payload, origin, actor_id)
VALUES (...), (...), ...;

-- 5. Same transaction, spike test instrumentation only: one awaited pg_notify
--    call per committed row in sequence order (production O5 publishes to Redis
--    only after COMMIT; pg_notify is not durability).

COMMIT;
```

Rules proven:
- The `SELECT ... FOR UPDATE` must happen **before** the duplicate lookup. Without it, two concurrent batches with the same `update_id` both miss the dedupe lookup and one fails with `board_updates_board_update_key` / duplicate key (mutation check). With it, the second batch waits on the board row lock, then sees the committed row and drops it as a duplicate.
- A duplicate-only batch commits no rows, does not increment `last_sequence`, and emits no notification. A mixed batch commits the new entries with consecutive sequences and reports the dropped IDs. Repeated `update_id`s inside one batch keep the first entry (payload/actor) and report the rest as duplicates.
- The row lock is held through COMMIT, so sequence order equals commit order across processes; sequences are gap-free. Two processes (15 updates each plus one shared duplicate, batches of 2 and 3) produced sequences `1..31` with one shared row and notifications in `1..31` order whose `updateId`s match the committed rows.
- `bigint` columns come back from `node-postgres` as strings; production T1.8 must keep sequence math exact (use `BigInt` or guarded conversion, never floating-point arithmetic on arbitrary values).
- Failure behavior (retry/backoff, degraded board, unknown commit outcome, idempotent resend) is T1.8; this spike proves the allocation/dedupe/ordering mechanism only.
- Gateway updates join the same queue before commit (ADR-0001 O2). Their `update_id` must be stable across retries; committed gateway updates are applied to the live doc only after commit (see §2).

## 7. S1 results summary

| ADR-0001 item | Result | Evidence |
|---|---|---|
| (a) read-only drops writes | Proven; still hits `beforeHandleMessage`; must skip shadow | `realtime.test.mjs` `(a)` |
| (b) per-update hook raw bytes for log | `onChange` gives applied bytes + origin; `beforeHandleMessage` gets envelope | `realtime.test.mjs` `(b)` |
| (c) server direct transaction broadcasts | Proven; origin `local` + context, `connection` null | `realtime.test.mjs` `(c)` |
| (d) hook veto + close code + queue drop | Veto/queue drop proven; stock throw reports code 1000 and leaves socket open; explicit `connection.webSocket.close(code, reason)` + throw delivers 4400 and closes socket | `realtime.test.mjs` `(d)` ×2 |
| (d2) provider outgoing sync messages | `outgoingMessage` exposes `UpdateMessage`; Sync Step2 is generic with empty bytes; wrap WebSocket `send` to count both | `realtime.test.mjs` `(d2)` |
| (e) server→client stateless `saved` | Target-only via `connection.sendStateless`; provider `onStateless` receives payload | `realtime.test.mjs` `(e)` |
| (f) two-process sequence queue | Gap-free, commit-ordered, concurrent dedupe | `persist-queue.test.mjs` (5 tests) |

No custom WebSocket-server fallback is needed: `beforeHandleMessage` veto works once paired with the explicit raw close.

## 8. Implementation checklist for T1.2/T1.7/T1.8

- [ ] T1.2: Hocuspocus server wiring, Stage 0 auth/read-only resolution, envelope parser, counter for accepted sync messages, per-connection stateless ack.
- [ ] T1.7: Stage 1 byte/struct/content checks and Stage 2 shadow validation; skip readOnly; explicit close+throw helper for 4400/4409; rebuild shadow on failure; fuzz suite.
- [ ] T1.8: Port `BoardPersistQueue` + `commitBatch` (FIFO, 50/batch, BigInt-safe sequences, SHA-256 update IDs, retries, fault injection), gateway commit-then-apply via direct connection context, `saved` acks after commit.
- [ ] `packages/crdt-client`: counting WebSocket wrapper (`WebSocketPolyfill`), idempotent close handling with 4400 vs 4409 vs disconnect, new-Y.Doc recovery flow.
