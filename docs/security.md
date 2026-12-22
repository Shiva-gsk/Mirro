# Mirro — Security and Authorization (v4)

## 1. Threat model
Protect board confidentiality/integrity, memberships, share links, realtime sessions, offline updates, comments, AI jobs and model output, and persistence. Assume malicious clients: forged requests/IDs, malformed payloads, replays, multiple sessions, arbitrary Yjs updates.

## 2. Authentication
- Passwords: argon2id. Login/register rate-limited per IP and account.
- Tokens: opaque, 256-bit random, only SHA-256 hash stored (`auth_tokens`). Revocable immediately. Session tokens expire in 7 days.
- Eval tokens are scoped to one board and exist only when `EVAL_MODE=true`.
- Never log tokens. TLS everywhere in deployment.
- Do not put bearer tokens in WebSocket URLs. The web route `/b/:id?token=` accepts a token once, moves it to `sessionStorage`, and removes it from the address bar.

## 3. Authorization
- Identity and role are resolved server-side on every REST call and at every WebSocket connect.
- Role cache TTL <= 5 s with explicit invalidation on role/membership/share-link changes.
- Role changes and member removal close that user's WebSocket sessions.
- Roles: owner (all), editor (objects, comments, AI, versions), commenter (read, comment), viewer (read). Matrix in `crdt-design.md` §5.
- A board ID is not authorization. Cross-board tokens get 403.

## 4. CRDT-specific security (ADR-0001)
- Yjs gives convergence, not authorization.
- Viewer/commenter WebSocket connections are read-only: write messages are dropped and counted (`ws_write_denied`).
- Editor updates are size-limited and validated on a shadow doc **before** they reach the live doc; merge-emergent violations are normalized afterwards.
- Offline edits are re-authorized by connection-time role. A non-writer's local state is never merged; the client keeps a downloadable recovery copy (ADR-0001 §6).
- `createdBy` on WebSocket-created objects is advisory.
- Awareness: server overwrites `user` identity fields from the authenticated connection; cursor/selection content is bounded.

## 5. Share links
256-bit random token, hash stored, one board + one role, expiry and revocation supported, never owner role. Accept endpoint rate-limited. Raw tokens never logged. Guests created through a link get `is_guest=true` users.

## 6. Input validation and limits
Explicit defaults (config values, overridable by env):
- JSON body 256 KB; Yjs update 1 MB; objects per batch 200; object count per board 10,000
- Object text 20,000 chars; comment 4,000 chars; <= 20 mentions
- AI prompt 1,000 chars; cluster selection <= 200 IDs
- WebSocket messages per connection per second capped; cursor updates ~20 Hz
- AI jobs: 10/min/user, 3 concurrent/board
Reject NaN/Infinity, out-of-range numbers, unknown types, unsupported style keys. Prevent frame cycles; validate connector references.

## 7. AI security
- Board content and prompts are untrusted data. They go in a delimited data block; the system prompt states that instructions in the data must be ignored.
- No model output is ever executed. Strict zod schema + semantic validation (known IDs, bounded counts, no URLs rendered as links, text length caps).
- Re-check role and referenced objects at claim and at server-fallback apply.
- The AI worker is isolated (ADR-0003): no gateway, least-privilege DB role, resource and time limits, key held only by the worker role, fixed provider URL.
- The UI discloses that board text is sent to the configured model provider. API keys are server-side only.
- Logs never contain prompts, board text or model output by default.

## 8. Operational
- `EVAL_MODE=false` by default; enable only on the evaluation deployment.
- CORS and WebSocket `Origin` allowlists. Security headers (via Vercel config and Fastify helmet).
- No stack traces to clients. Dependency lockfiles and audit in CI.
- Audit log for role changes, share-link create/revoke, board delete, restore, AI revert.
- Secrets only in host/Vercel environment variables. The repo is public: nothing sensitive in git, `.env.example` only.

## 9. Required security tests
- Viewer/commenter cannot create/patch/delete through REST.
- Viewer/commenter WebSocket write attempts do not change the board.
- Forged user ID/role/`createdBy` ignored for authorization.
- Token for board A is rejected on board B (403).
- Expired, revoked, and malformed tokens rejected (401).
- Revoked or expired share link rejected.
- Role downgrade closes live WebSocket sessions and the user cannot write after reconnect.
- Offline edits from a demoted user are not merged.
- Oversized or invalid Yjs updates are rejected before apply and never reach a peer.
- AI proposal with unknown IDs, oversize counts, or injected fields rejected.
- Eval routes return 404 when `EVAL_MODE` is off.
- Stage 1 rejects: binary/embed/doc content, non-Y.Map nested types, oversized updates.
- Stage 2 rejects, for new values **and overwrites**: unknown roots and keys, non-finite or out-of-range numbers, oversized strings, and changed `type`/`id`/`schemaVersion`/AI markers. Updates with missing dependencies close with `4409 resync` and are not a rejection/strike (ADR-0001 §2).
- Stage 3 normalizes: frame cycles, dangling references, object-count overflow.
- The worker DB role cannot read `users`, `auth_tokens`, comments or notifications.
- The production web bundle contains no evaluation hooks.
