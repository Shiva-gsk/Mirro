# Mirro — API and Service Contracts

## 1. Conventions
- Base path: `/api`.
- JSON request/response bodies unless specified.
- Authentication: `Authorization: Bearer <token>`.
- All IDs are opaque strings (UUIDs in the initial implementation).
- Errors use a consistent shape:

```json
{
  "error": {
    "code": "FORBIDDEN",
    "message": "You do not have permission to perform this action",
    "request_id": "..."
  }
}
```

Use appropriate HTTP status codes: 400 invalid input, 401 unauthenticated, 403 forbidden, 404 absent/inaccessible resource, 409 conflict/stale request, 413 too large, 429 rate limited, 500 unexpected failure, 503 dependency unavailable.

## 2. Required evaluation hooks

Evaluation routes are enabled only when `EVAL_MODE=true`. They must use real database records, real tokens, real role checks, and the normal CRDT mutation gateway. Do not implement a separate in-memory board path.

### Create evaluation session
`POST /api/eval/session`

Request: empty JSON body or omitted body.

Response `201`:
```json
{
  "board_id": "uuid",
  "owner_token": "opaque-bearer-token",
  "editor_token": "opaque-bearer-token",
  "commenter_token": "opaque-bearer-token",
  "viewer_token": "opaque-bearer-token"
}
```

Creates a board, four users (or deterministic test identities scoped to this session), board membership records, and credentials. Tokens must be cryptographically random, scoped, and stored hashed. Return exact keys above.

### List board objects
`GET /api/boards/{board_id}/objects`

Requires a valid bearer token with read access.

Response `200`:
```json
{
  "objects": [
    {
      "id": "uuid",
      "type": "sticky",
      "x": 100,
      "y": 100,
      "w": 200,
      "h": 120,
      "text": "Example"
    }
  ]
}
```

The response must be derived from canonical Yjs state, not an independently maintained object table. Stable deterministic ordering is recommended.

### Create board object
`POST /api/boards/{board_id}/objects`

Requires owner/editor.

Request:
```json
{
  "type": "sticky",
  "x": 100,
  "y": 100,
  "w": 200,
  "h": 120,
  "text": "Example"
}
```

Allowed types: `sticky`, `rect`, `ellipse`, `text`, `connector`, `frame`.

Response `201`:
```json
{ "id": "uuid" }
```

The API must call the same realtime mutation gateway used by the canvas. A successful response means the mutation met the documented durability acknowledgement policy.

### Patch board object
`PATCH /api/boards/{board_id}/objects/{id}`

Requires owner/editor.

Request: partial object fields, e.g.
```json
{ "x": 250, "text": "Updated" }
```

Only allowlisted mutable fields are accepted. `id`, `createdBy`, and `createdAt` are immutable. Return `200` with canonical updated object or a minimal documented success response; preserve the evaluator's expected compatibility.

### Optional delete
`DELETE /api/boards/{board_id}/objects/{id}`

Requires owner/editor. Returns `204`.

## 3. Core API

### Workspaces
- `POST /api/workspaces`
- `GET /api/workspaces`
- `GET /api/workspaces/{workspace_id}`
- `PATCH /api/workspaces/{workspace_id}`
- `POST /api/workspaces/{workspace_id}/members`
- `PATCH /api/workspaces/{workspace_id}/members/{user_id}`
- `DELETE /api/workspaces/{workspace_id}/members/{user_id}`

### Boards
- `POST /api/workspaces/{workspace_id}/boards`
- `GET /api/boards/{board_id}`
- `PATCH /api/boards/{board_id}`
- `DELETE /api/boards/{board_id}`
- `GET /api/boards/{board_id}/members`
- `PUT /api/boards/{board_id}/members/{user_id}`

### Share links
- `POST /api/boards/{board_id}/share-links`
- `GET /api/boards/{board_id}/share-links`
- `DELETE /api/boards/{board_id}/share-links/{share_link_id}`
- `POST /api/share/{token}/accept` (if login/acceptance flow is used)

Share link role must be one of editor/commenter/viewer. Owner role cannot be granted by link.

### Comments and mentions
- `GET /api/boards/{board_id}/comments?object_id=...`
- `POST /api/boards/{board_id}/comments`
- `PATCH /api/boards/{board_id}/comments/{comment_id}`
- `POST /api/boards/{board_id}/comments/{comment_id}/resolve`
- `GET /api/notifications`
- `POST /api/notifications/{notification_id}/read`

Comment create body:
```json
{
  "object_id": "optional-object-id",
  "parent_comment_id": null,
  "body": "Please revisit this assumption",
  "mentioned_user_ids": []
}
```

Mention targets must be board members and notification creation must be idempotent.

### AI
- `POST /api/boards/{board_id}/ai/cluster`
- `POST /api/boards/{board_id}/ai/diagram`
- `POST /api/boards/{board_id}/ai/summary`
- `GET /api/ai/jobs/{job_id}`
- `POST /api/ai/jobs/{job_id}/cancel` (best effort)

All AI endpoints require owner/editor initially. Commenter/viewer cannot create AI jobs unless a later product decision changes this.

Cluster request:
```json
{ "object_ids": ["id-1", "id-2"] }
```

Diagram request:
```json
{ "prompt": "Draw the architecture of a URL shortener" }
```

Summary request:
```json
{ "scope": "board" }
```

Job response:
```json
{
  "job_id": "uuid",
  "status": "queued",
  "progress": 0
}
```

Job status:
```json
{
  "job_id": "uuid",
  "status": "running",
  "progress": 40,
  "result": null,
  "error": null
}
```

AI worker result is a proposal. API/realtime revalidates board access, base state, referenced IDs, object schema, and bounds before applying it.

## 4. Realtime contract

WebSocket URL: `/realtime?board_id=<id>&token=<short-lived-token>` (or secure subprotocol/header mechanism supported by client; avoid query-string bearer tokens in production logs).

The connection:
- Authenticates user and board scope.
- Negotiates Yjs sync.
- Exposes Awareness.
- Rejects unauthorized writes.
- Closes or downgrades sessions on permission revocation.

The implementation must document the exact provider protocol and version. Browser and server must use compatible Yjs and provider versions.

## 5. Internal service contracts

### API → realtime mutation
`POST /internal/boards/{board_id}/mutations`

```json
{
  "request_id": "uuid",
  "origin": "eval",
  "actor_id": "resolved-server-user-id",
  "command": {
    "type": "object.create",
    "object": {
      "id": "uuid",
      "type": "sticky",
      "x": 0,
      "y": 0,
      "w": 200,
      "h": 120,
      "text": "..."
    }
  }
}
```

This endpoint is internal-only and service-authenticated. `actor_id` must be bound to trusted service context, not accepted from public clients.

Response:
```json
{
  "request_id": "uuid",
  "update_id": "uuid",
  "object": { "id": "uuid", "type": "sticky", "x": 0, "y": 0, "w": 200, "h": 120 }
}
```

### Realtime → API authorization
Define an internal role-resolution endpoint or signed short-lived claims. Claims must include user ID, board ID, role, expiry, and session identifier. Revocation strategy must be documented and tested.

## 6. Compatibility requirements
- Keep the four evaluation route shapes and response keys exact.
- Do not require extra fields in evaluator requests.
- Bearer tokens must work for all four roles.
- REST writes must be visible through WebSocket to already connected browsers.
- WebSocket writes must be visible through REST GET.
- The evaluation flag must default off.
