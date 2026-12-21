# Mirro — Security and Authorization

## 1. Threat model

Protect:
- Board confidentiality and integrity.
- Workspace membership and ownership.
- Share-link access.
- Realtime sessions and offline updates.
- Comments, mentions, notifications.
- AI jobs and model-generated content.
- Persistence and internal service interfaces.

Assume clients can be malicious: they can alter requests, forge IDs, send malformed payloads, replay requests, open multiple sessions, and submit arbitrary CRDT updates.

## 2. Authentication
- Use a maintained authentication library/provider.
- Store password hashes using a modern password hashing algorithm if passwords are supported.
- Use short-lived access tokens and rotation/revocation for refresh credentials.
- Never log bearer tokens.
- Use TLS in deployed environments.
- Apply rate limits to login, token issuance, and evaluation session creation.

## 3. Authorization
Authorization is evaluated server-side for every protected operation.

Board roles:
- Owner: full board administration and content control.
- Editor: create/update/delete board objects, comment, use AI.
- Commenter: read and comment; cannot mutate board objects or invoke AI.
- Viewer: read only.

Rules:
- Resolve user identity from verified credentials.
- Resolve board membership from database or a safely invalidated authorization cache.
- Do not accept role claims from browser state.
- Recheck permission for every REST mutation and AI result application.
- WebSocket sessions must react to role changes; close or update existing sessions.
- A board ID being difficult to guess is not authorization.

## 4. CRDT-specific security
Yjs ensures convergence, not authorization.

A malicious viewer could construct a raw Yjs update. The server must not blindly apply arbitrary updates from a viewer or commenter.

Preferred approach:
- Clients submit typed mutation commands.
- Server validates role, command, payload, and object-level constraints.
- Server applies commands to the canonical Y.Doc.
- Server broadcasts accepted updates.

If direct client Yjs updates are used for low-latency optimistic sync, the server must have a robust authorization/validation design that can identify the principal and permitted changes. Do not assume the update bytes themselves carry trustworthy user identity.

Offline updates must be reauthorized when reconnecting. A user whose role was revoked must not be able to replay previously generated unauthorized edits into the shared board.

## 5. Share links
- Generate at least 256 bits of cryptographically secure randomness.
- Store a one-way hash, not the raw token.
- Scope link to one board and one role.
- Support expiry and revocation.
- Never permit owner role through a share link.
- Rate-limit token guessing and acceptance.
- Avoid putting raw tokens in analytics or logs.
- Consider requiring sign-in before accepting edit/comment links.

## 6. Input validation and abuse limits
Set explicit limits for:
- JSON body size.
- Yjs update size.
- Object count per request.
- Text length.
- Coordinate and dimension ranges.
- Number of selected IDs in AI requests.
- Comment length and mention count.
- AI prompt length.
- WebSocket message rate.
- Cursor update rate.
- AI job rate per user and board.

Validate IDs and references. Prevent frame parent cycles. Validate connector endpoints. Reject NaN, Infinity, negative dimensions, unsupported style keys, and malformed Unicode/control content where relevant.

## 7. AI security
- Treat prompts, board content, and model output as untrusted.
- Never execute model-generated code, SQL, shell commands, or arbitrary URLs.
- Use strict JSON schema validation.
- Limit generated object counts and payload sizes.
- Validate every generated edge and referenced object.
- Prevent prompt injection in board text from granting tools or permissions.
- Recheck actor role and board state before applying results.
- Avoid sending board data to external model providers without a documented privacy policy and user-facing disclosure.
- Redact sensitive content from logs.

## 8. Internal services
- Internal mutation and worker endpoints are not public.
- Authenticate service-to-service calls.
- Use least-privilege database credentials per service where practical.
- Restrict network access between containers/services.
- Validate service payloads just like public input.
- Rotate service secrets.

## 9. Operational security
- Keep `EVAL_MODE=false` by default.
- Do not expose evaluation-session creation on public production deployments unless explicitly required for evaluation.
- Use dependency scanning and lockfiles.
- Back up PostgreSQL and test restore.
- Apply security headers and CORS allowlists.
- Do not expose stack traces or internal errors to clients.
- Audit role changes, share-link creation/revocation, board deletion, and version restore.

## 10. Required security tests
- Viewer cannot create, patch, or delete objects through REST.
- Commenter cannot create, patch, or delete objects.
- Viewer/commenter cannot mutate through WebSocket.
- Forged user ID or role is ignored.
- Cross-board token access is denied.
- Revoked share link is rejected.
- Expired token is rejected.
- Permission downgrade invalidates existing WebSocket access.
- Oversized/malformed CRDT update is rejected.
- Offline update from revoked editor is not accepted.
- AI output with invalid IDs or malicious fields is rejected.
- Internal mutation endpoint rejects unauthenticated callers.
