# Mirro — API and Service Contracts (v4)

> **Contract v1 frozen (2026-12-23).** The machine-readable shapes live in `@mirro/contracts` `1.0.0`; change rules and the frozen surface are in `docs/contracts-v1.md`. Additive changes only; breaking changes need an ADR and a contract major bump.

## 1. Conventions
- Base path `/api`. JSON bodies. `Authorization: Bearer <opaque token>` (user session or eval token).
- Errors: `{ "error": { "code": "FORBIDDEN", "message": "...", "request_id": "..." } }`.
- Status codes:
  - 400 invalid input (including field too long / out of range)
  - 401 missing/invalid/expired token
  - 403 authenticated but not allowed (insufficient role **or** not a member / token scoped to another board)
  - 404 resource does not exist (unknown board ID, unknown object ID, unknown job; tombstoned objects are 404 for PATCH, while DELETE is idempotent -> 204)
  - 409 conflict or stale request
  - 413 request body over the size limit
  - 429 rate limited (never for eval-scoped tokens at grader concurrency)
  - 503 dependency unavailable / persistence not confirmed (the write is normally absent; if the commit outcome was unknown it may appear later)
- Request IDs: accept `X-Request-Id`, otherwise generate; echo in responses and logs.

## 2. Required evaluation hooks (exact shapes)
Enabled only when `EVAL_MODE=true`; default off. They use real DB records, real tokens, real role checks, and the MutationGateway. No separate in-memory path.

### POST /api/eval/session
Empty/omitted body. `201`:
```json
{ "board_id": "uuid", "owner_token": "...", "editor_token": "...", "commenter_token": "...", "viewer_token": "..." }
```
Exactly these keys. Creates workspace, board, four users, memberships, four tokens scoped to the board (`auth_tokens.kind='eval'`).

### GET /api/boards/{board_id}/objects
Any role. `200 {"objects":[{id,type,x,y,w,h,text,...}]}`. Excludes tombstoned objects. Ordered by `z` then `id`. Extra fields allowed. Must reflect all writes already acknowledged to any client (read-after-write), including writes from other instances (catch up from DB log first).

### POST /api/boards/{board_id}/objects
Owner/editor. Body: `{type, x, y, w, h, text}`; every field except `type` is optional and defaulted (`crdt-design.md` §3). `201 {"id":"uuid"}` — exactly `id`. Returns only after the commit (D1). Optional `Idempotency-Key` header (UUID): the object ID and `update_id` are derived from `(board_id, user, key)`, so a retry returns the same `id` and creates nothing new. Unknown fields stripped. Invalid type/number/oversized text -> 400.

### PATCH /api/boards/{board_id}/objects/{id}
Owner/editor. Partial fields from the mutable allowlist: `x,y,w,h,z,text,style,parentId,sourceId,targetId,sourceAnchor,targetAnchor`. `id,type,createdBy,createdAt,deleted` are not patchable (unknown/immutable fields are stripped; if nothing remains -> 400). `200` returns the full canonical object. Missing or tombstoned object -> 404.

### DELETE /api/boards/{board_id}/objects/{id}
Owner/editor. `204`. Tombstones the object. Idempotent (second delete -> 204); unknown object -> 404.

### Role matrix for hooks
| Call | owner | editor | commenter | viewer | no/invalid token |
|---|---|---|---|---|---|
| GET objects | 200 | 200 | 200 | 200 | 401 |
| POST/PATCH/DELETE | 2xx | 2xx | 403 | 403 | 401 |
| Any call with a token for another board | 403 | | | | |

### Rate limits
Eval-scoped tokens are exempt from per-token limits. The only caps are body size and a high per-board ceiling (>= 500 write req/s). Session creation: >= 60/min per IP.

## 3. Auth
- `POST /api/auth/register {email, password, display_name}` -> `201 {user, token}`
- `POST /api/auth/login {email, password}` -> `200 {user, token}` (rate-limited; argon2id)
- `POST /api/auth/logout` -> revokes current token
- `GET /api/me` -> `{user}`

## 4. Workspaces and boards
- `POST /api/workspaces`, `GET /api/workspaces`, `GET/PATCH /api/workspaces/{id}`
- `POST /api/workspaces/{id}/members`, `PATCH|DELETE /api/workspaces/{id}/members/{user_id}`
- `POST /api/workspaces/{id}/boards`, `GET /api/workspaces/{id}/boards`
- `GET/PATCH/DELETE /api/boards/{board_id}` (`GET` includes caller's `role`)
- `GET /api/boards/{board_id}/members` (display names for mention autocomplete)
- `PUT /api/boards/{board_id}/members/{user_id}` `{role}` — owner only; role change closes that user's WebSocket sessions (ADR-0001)
- `DELETE /api/boards/{board_id}/members/{user_id}`

## 5. Share links
- `POST /api/boards/{board_id}/share-links {role, expires_in_hours?}` -> `201 {id, url, token}` (raw token shown once)
- `GET /api/boards/{board_id}/share-links` (no raw tokens)
- `DELETE /api/boards/{board_id}/share-links/{id}`
- `POST /api/share/{token}/accept {display_name?}` — if unauthenticated, creates a guest user and returns `{user, token, board_id, role}`; if authenticated, adds membership (never lowers an existing role). Rate-limited. Web route: `/s/:token`.

## 6. Versions
- `GET /api/boards/{board_id}/versions` -> `[{id,label,kind,created_by,created_at}]`
- `POST /api/boards/{board_id}/versions {label}` — owner/editor
- `GET /api/boards/{board_id}/versions/{version_id}/objects` — read-only preview JSON
- `POST /api/boards/{board_id}/versions/{version_id}/restore {confirm:true}` — owner/editor -> `{backup_version_id, update_id}`

## 7. Comments and notifications
- `GET /api/boards/{board_id}/comments?object_id=`
- `POST /api/boards/{board_id}/comments` body `{object_id?, parent_comment_id?, body, mentioned_user_ids[]}` — commenter and above. Mentions must be board members (else 400). Notification creation idempotent.
- `PATCH /api/boards/{board_id}/comments/{id}` (author only), `POST .../{id}/resolve`, `POST .../{id}/reopen`
- `GET /api/notifications?unread=true`, `POST /api/notifications/{id}/read`, `POST /api/notifications/read-all`
- `GET /api/events` (SSE, optional): `notification` and `comment` events. Clients fall back to polling every 5 s.

## 8. AI
Owner/editor only.
- `POST /api/boards/{board_id}/ai/cluster {object_ids[]}`
- `POST /api/boards/{board_id}/ai/diagram {prompt, anchor?:{x,y}}`
- `POST /api/boards/{board_id}/ai/summary {scope:"board"}`
- Optional header `Idempotency-Key` (UUID per user action). Response `202 {job_id,status:"queued",progress:0}`; a repeat with the same key by the same user on the same board returns `200` with the existing job.
- `GET /api/ai/jobs/{job_id}` -> `{job_id,kind,status,progress,stage,apply_state,proposal?,result?,error?}` (proposal included only for the requester and only while `apply_state` is `pending`/`claimed`; `result` is `{applied, skipped}` when available)
- `POST /api/ai/jobs/{job_id}/cancel` (best effort)
- `POST /api/ai/jobs/{job_id}/claim` -> `{proposal, claim_token, lease_expires_at}`; `409` if already claimed/applied; `403` if the caller is not the requester or lost write access
- `POST /api/ai/jobs/{job_id}/applied {claim_token}` -> `200`; if the fallback already applied it, `200 {already_applied:true}`; wrong/expired token -> `409`
- `POST /api/ai/jobs/{job_id}/revert` (server-applied results; compensating transaction; idempotent)
State machine, SQL transitions, leases and fencing: ADR-0004.
Proposal schemas: `ai-spec.md`.

## 9. Realtime contract
- URL `wss://<backend>/realtime`, Hocuspocus document name `board:<board_id>`.
- Token is sent in the Hocuspocus authentication message, not in the URL.
- `Origin` must be on the allowlist.
- Server behavior: authenticate, resolve role, mark viewer/commenter read-only, validate editor updates **before** applying them (ADR-0001 §2), ack saves after commit, close the connection on role change/revocation.
- Server -> client stateless message: `{type:"saved", n:<number>}` (cumulative count of this connection's update messages that are committed, ~4/s max; ADR-0001 §5). Client -> server stateless messages are rejected.
- Close codes: `4400 rejected:<reason>` (run client recovery, ADR-0001 §6); `4409 resync` (missing dependencies; keep the doc and reconnect); `1013` (persistence backlog; keep the doc and retry).
- Limits: incremental update 1 MB, sync-step2 5 MB, <= 100 messages/s per connection (`env.md`). The first rejected message closes the connection; 3 rejections per user in 60 s block reconnect for 60 s.
- Pin exact versions of `yjs`, `@hocuspocus/server`, `@hocuspocus/provider` in the lockfile and document them in `docs/realtime-protocol.md` (written in spike S1).

## 10. Internal gateway (in-process)
```ts
interface MutationGateway {
  apply(ctx: { principal: Principal; boardId: string; requestId: string; origin: "user"|"ai"|"restore"|"eval" },
        command: BoardCommand): Promise<{ updateId: string; objects: BoardObject[] }>;
  read(boardId: string): Promise<BoardObject[]>;
}
```
No internal HTTP endpoint exists in the core build.

## 11. Health and config
`GET /healthz`, `GET /readyz` (no auth).
`GET /api/config` (no auth) -> `{"eval_mode": boolean, "ai_enabled": boolean}`. The web app uses `eval_mode` as the runtime gate for evaluation hooks (`ui-spec.md` §4).

## 12. Compatibility checklist
- Four hook shapes exact; eval flag default off.
- REST writes visible to connected browsers live; WebSocket edits visible through GET.
- Bearer tokens work for all four roles.
- Web app route `/b/:boardId?token=<token>` accepts an eval/session token (see `ui-spec.md`).
