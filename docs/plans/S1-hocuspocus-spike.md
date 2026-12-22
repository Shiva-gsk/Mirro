# S1 — Hocuspocus Realtime Spike Plan

- **Task:** S1 (`docs/backlog.md` §1); trace: realtime durability/security (ADR-0001), Engineering/Realtime.
- **Status:** Done (2026-12-22).
- **Owner:** integrator.
- **Sources of truth:** `docs/backlog.md` S1 list, `docs/decisions/ADR-0001-mutation-model-and-durability.md`, `docs/testing-strategy.md` §5/§7.
- **Dependencies:** `@hocuspocus/server@4.11.0`, `@hocuspocus/provider@4.11.0`, `ws@8.23.4`, `yjs@13.6.33`, PostgreSQL from `infra/migrations`.

## Goal

Prove or disprove with runnable tests each Hocuspocus 4.11 assumption behind ADR-0001, and prove the per-board persist queue plus `boards` row-lock sequence allocation is gap-free and commit-ordered across two processes. Output `docs/realtime-protocol.md` plus amendments to ADR-0001 (including a custom-server fallback if the hook cannot veto).

## Test matrix

| Item | Test file | Claim |
|---|---|---|
| (a) | `tests/spikes/s1/realtime.test.mjs` | Read-only connections have their sync step2 and update writes dropped before apply/broadcast (both live edits and pre-connect offline edits), and still reach `beforeHandleMessage` so Stage 2 must explicitly skip read-only connections. |
| (b) | `tests/spikes/s1/realtime.test.mjs` | `onChange` delivers the exact applied Yjs update bytes plus transaction origin/connection for the log; awareness does not trigger it; raw wire bytes in `beforeHandleMessage` are the full message envelope. |
| (c) | `tests/spikes/s1/realtime.test.mjs` | `openDirectConnection().transact()` mutates the server document and broadcasts to connected clients; `onChange` sees origin `local`. |
| (d) | `tests/spikes/s1/realtime.test.mjs` | Throwing in `beforeHandleMessage` blocks the update before apply, drops queued messages and removes the connection; record exactly what close code/reason and socket state the stock provider sees, then prove the explicit `connection.webSocket.close(4400, reason)` + throw protocol closes with our code. |
| (d2) | `tests/spikes/s1/realtime.test.mjs` | The provider emits outgoing messages; verify wire-level counting of sync step2/update messages and identify exactly what the event exposes. |
| (e) | `tests/spikes/s1/realtime.test.mjs` | `connection.sendStateless('{"type":"saved","n":...}')` reaches the provider `onStateless` handler. |
| (f) | `tests/spikes/s1/persist-queue.test.mjs` | Two separate worker processes writing to one board via per-board FIFO queue + `boards ... FOR UPDATE` produce gap-free sequences 1..N, unique update IDs, successful duplicate re-send, and PostgreSQL NOTIFY order (commit order) matching sequence order. |

## Public seams (agreed before implementation)

- Tests live under `tests/spikes/s1/` and run with `pnpm test:spike-s1` (`node --test --test-concurrency=1 tests/spikes/s1`).
- Realtime tests start a local `@hocuspocus/server` on an ephemeral `127.0.0.1` port; clients use `@hocuspocus/provider` with the `ws` WebSocket polyfill.
- Persist queue spike lives under `tests/spikes/s1/persist-queue.mjs` and exports `BoardPersistQueue` and `commitBatch`; the child worker is `tests/spikes/s1/persist-worker.mjs`. Postgres tests reuse `tests/migrations/helpers.mjs` (`createTestDatabase`) and `infra/migrations/apply.mjs`.
- Because spikes are throwaway discovery code, production modules (`services/backend/src/realtime/**`) are not created here; T1.2/T1.8 port only the proven mechanism.

## Non-goals

- No full realtime module, validation stages, gateway replica, auth against `auth_tokens`, or persistence wiring (T1.2/T1.7/T1.8).
- No retry/backoff fault injection beyond the duplicate-resend ordering requirement; T1.8 owns failure matrix tests.
- No S2–S5 work.

## Outcome

- **Result:** All S1 items are proven by runnable tests; no custom WebSocket-server fallback is needed.
- **Tests:** `pnpm test:spike-s1` -> 12/12 pass (7 realtime tests in `tests/spikes/s1/realtime.test.mjs`, 5 persistence tests in `tests/spikes/s1/persist-queue.test.mjs`).
- **Key findings:**
  - Read-only viewer/commenter Sync Step2 and Update messages are dropped by Hocuspocus before apply/broadcast and never reach `onChange`, but they still reach `beforeHandleMessage`; Stage 2 must skip `connection.readOnly`.
  - `beforeHandleMessage` receives the full wire envelope; the extracted sync payload matches `onChange.update` byte-for-byte. Editor origins are `{source:"connection", connection}`; direct connection transactions are `{source:"local", context}` with `connection` null and broadcast to connected clients; awareness does not trigger `onChange`.
  - Stock throw in `beforeHandleMessage` vetoes apply and clears queued messages, but sends only a protocol CLOSE whose reason is delivered with synthetic code `1000`, leaving the raw socket OPEN. Calling `connection.webSocket.close(code, reason)` before throwing delivers `4400` + reason on the raw socket, closes it, and leaves content untouched. Provider close/disconnect callbacks may fire twice on a raw close.
  - `outgoingMessage` exposes typed `UpdateMessage` but Sync Step2 is a generic `OutgoingMessage` with empty bytes; counting Sync Step2/Update at the WebSocket `send` wire level works and sees step1/step2/update distinctly.
  - `connection.sendStateless('{"type":"saved","n":...}')` reaches only that connection's `onStateless`; `broadcastStateless` reaches all.
  - `SELECT ... FROM boards WHERE id = $1 FOR UPDATE` must precede the duplicate lookup: concurrent same-`update_id` batches otherwise race into the unique constraint. With the lock first, two processes commit gap-free sequences `1..31` in commit order with one shared row deduped and notifications matching committed rows.
- **Docs/ADR:** Added `docs/realtime-protocol.md` (wire envelope, hook order, read-only behavior, rejection close protocol, ack counting, persist queue SQL). Amended ADR-0001 to rev 5 with the explicit-close protocol and counting WebSocket seam; recorded that `4409` uses the same mechanism (T1.7 tests both codes) and that `pg_notify` is spike-only instrumentation.
- **Mutation checks:**
  - Removing `FOR UPDATE` from `commitBatch` -> concurrent same-`update_id` test fails with `board_updates_board_update_key` duplicate key.
  - Removing committed-row dedupe in `commitBatch` -> FIFO/dedupe test fails with the same unique constraint on re-send.
  - Removing the explicit `connection.webSocket.close(...)` before throw -> explicit-close test times out waiting for raw socket close.
  - Setting viewer/commenter `connectionConfig.readOnly = false` in test (a) -> read-only drop test fails because viewer writes are applied.
- **Review:** Five-axis review approved. Findings fixed during review: SQL set-based `pg_notify` ordering replaced with one awaited call per row in sequence order; notification `updateId` order asserted against DB rows; within-batch duplicate test and `actorId` coverage added; lint `no-this-alias` fixed via socket arrays; dead helper exports removed; doc overclaims corrected (`error.code` is dropped by Hocuspocus, browser wrapper and `4409` not yet exercised).
- **Verification:** `pnpm test:spike-s1` (12 pass), `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:migrations`, `pnpm test:build-integrity` all green (see `progress.md` §10).
- **Known limitations / follow-up:** Spikes are throwaway reference code; T1.2/T1.7/T1.8 port the mechanisms into production with strict TS, BigInt-safe sequences, retry/backoff error handling, browser WebSocket wrapper parity, and tests for both `4400` and `4409`. CI job `spike-s1` runs against the `postgres:16` service.
