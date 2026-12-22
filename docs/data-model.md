# Mirro — Data Model (v4)

## 1. Conventions
- PostgreSQL is the durable store for metadata and CRDT persistence. Board objects live only in Yjs state (snapshots/updates/versions); relational tables never become a second object store.
- UUID primary keys unless stated. All timestamps `timestamptz` (UTC).
- Foreign keys and indexes mandatory. Secrets and tokens are stored only as hashes.
- Migrations: forward-only, one per change, run from an empty database in CI.

## 2. Identity and access

### users
`id uuid PK`, `email citext unique null` (null for guests/eval), `display_name text`, `password_hash text null` (argon2id), `is_guest bool default false`, `is_system bool default false`, `created_at`, `updated_at`.
Seed one system user "Mirro AI" with a fixed UUID (author of AI comments).

### auth_tokens
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| user_id | uuid FK | |
| token_hash | bytea unique | SHA-256 of a 256-bit random token |
| kind | text | `session` / `eval` |
| board_id | uuid null FK | set for `eval` tokens: token only works for that board |
| expires_at | timestamptz | session 7 d; eval 7 d |
| revoked_at | timestamptz null | |
| created_at | timestamptz | |
The same table backs REST bearer auth and WebSocket auth.

### workspaces / workspace_members
`workspaces(id, name, created_by, created_at)`; `workspace_members(workspace_id, user_id, role owner|admin|member, joined_at)` composite PK.
**Access rule:** board access comes only from `board_members`. Workspace membership alone grants no board access. The board owner (or workspace owner/admin) can add workspace members to a board with a role.

### boards
`id, workspace_id FK, name, created_by, last_sequence bigint default 0, created_at, updated_at, deleted_at null`. The `degraded` state in ADR-0001 is per-instance runtime/metric state, not a persisted column.

### board_members
`board_id, user_id` composite PK, `role owner|editor|commenter|viewer`, `added_by`, `created_at`. Exactly one owner per board; ownership transfer is transactional.

### board_share_links
`id, board_id, token_hash bytea unique, role editor|commenter|viewer, expires_at null, revoked_at null, created_by, created_at`.
Raw token is returned once at creation. Revoking a link does not remove members who already joined; the owner removes members separately.

## 3. CRDT persistence

### board_updates
`id uuid PK, board_id FK, update_id text, sequence bigint, payload bytea, origin text (user|ai|restore|eval|repair), actor_id uuid null, created_at`.
Unique `(board_id, sequence)` and `(board_id, update_id)`. `update_id` is the SHA-256 of the bytes for WebSocket updates; the writer filters existing IDs before allocating sequences (ADR-0001 O3).

### board_snapshots
`id, board_id, covered_sequence bigint, state bytea, encoding text ('raw'|'gzip'), raw_bytes int, state_hash text (hash of the **uncompressed** state), created_at, created_by null`. Index `(board_id, covered_sequence DESC)`.

### board_versions
`id, board_id, state bytea, encoding text ('raw'|'gzip'), raw_bytes int, state_hash, covered_sequence bigint (informational), label null, kind checkpoint|manual|restore_backup, created_by null FK users, created_at`.
A version **owns its full state blob**; it never depends on retained update rows (ADR-0005). Index `(board_id, created_at DESC)`.

## 4. Collaboration

### comments
`id, board_id, object_id text null, parent_comment_id null FK, author_id FK, body text (<= 4,000), resolved_at null, created_at, updated_at`.
If the referenced object is later tombstoned, the thread stays visible under "deleted object".

### comment_mentions
`comment_id, mentioned_user_id` composite PK, `created_at`.

### notifications
`id, user_id, type mention|comment|share|ai_done, resource_type text, resource_id text, payload jsonb (minimal), read_at null, created_at`.
Unique `(user_id, type, resource_type, resource_id)` for mentions to make creation idempotent.

## 5. AI

### ai_jobs
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| board_id | uuid FK | |
| requested_by | uuid FK users | |
| kind | text | cluster / diagram / summary / critique (bonus) |
| status | text | queued / running / succeeded / failed / cancelled |
| progress | smallint | 0–100 |
| stage | text null | human-readable stage |
| input | jsonb | validated request |
| proposal | jsonb null | validated proposal (see ai-spec) |
| result | jsonb null | apply result `{applied, skipped}` (ai-spec §5) |
| apply_state | text | none / pending / claimed / server_applying / applied / reverted / skipped / failed (ADR-0004) |
| claim_token | uuid null | fencing token for the client claim |
| claim_expires_at | timestamptz null | client lease (10 s) |
| applied_via | text null | client / server |
| applied_at | timestamptz null | |
| locked_by | text null | worker lease owner |
| lock_expires_at | timestamptz null | worker lease (30 s, heartbeat every 10 s) |
| cancel_requested | bool default false | |
| error_code, error_message | text null | safe values only |
| idempotency_key | text null | unique `(requested_by, board_id, idempotency_key)`; NULL bypasses dedupe |
| attempts | smallint default 0 | |
| created_at, started_at, completed_at, updated_at | timestamptz | |
Queue pull: `SELECT ... WHERE status='queued' FOR UPDATE SKIP LOCKED`.

## 6. Audit
`audit_log(id, board_id null, actor_id null, action text, payload jsonb, created_at)` for role changes, share-link create/revoke, board delete, version restore, AI revert.

## 7. Board object schema (logical)
Authoritative definition: `crdt-design.md` §2 and `packages/board-schema`.

```ts
type BoardObjectType = "sticky"|"rect"|"ellipse"|"text"|"connector"|"frame";
interface BoardObject {
  id: string; type: BoardObjectType;
  x: number; y: number; w: number; h: number; z: number;
  text?: string;
  style?: { fill?: string; stroke?: string; strokeWidth?: number; fontSize?: number;
            fontFamily?: string; textColor?: string; cornerRadius?: number; endArrow?: boolean };
  parentId?: string; sourceId?: string; targetId?: string;
  sourceAnchor?: string; targetAnchor?: string;
  deleted?: boolean; deletedAt?: number;
  createdBy?: string; createdAt?: number;
}
```
Eval GET returns at least `id,type,x,y,w,h,text` for non-deleted objects, ordered by `z` then `id`.

### Validation defaults
- `x,y` in ±1,000,000; non-connector `w,h` in (0, 100000]; connector `w,h` in ±100000.
- `text` <= 20,000 chars (sticky <= 2,000 recommended in UI); style keys allowlisted; colors match `#RRGGBB(AA)` or named allowlist.
- Unknown fields: **stripped** on REST/gateway; dropped by repair on WebSocket path.
- Object count per board <= 10,000.

## 8. Indexes
`boards(workspace_id, updated_at DESC)`, `board_members(user_id, board_id)`, `board_updates(board_id, sequence)`, `board_snapshots(board_id, covered_sequence DESC)`, `board_versions(board_id, created_at DESC)`, `comments(board_id, object_id, created_at)`, `notifications(user_id, read_at, created_at DESC)`, `ai_jobs(board_id, created_at DESC)`, `ai_jobs(status, created_at)`, `auth_tokens(token_hash)`.

## 9. Eval data
`POST /api/eval/session` creates a workspace, a board, four users (`eval-<session>-<role>@eval.invalid`), `board_members`, and four `eval` tokens scoped to the board. Eval data older than 7 days may be purged by a scheduled cleanup.

## 10. Retention and compression
Defaults are env-configurable (`env.md`).
- **Compression:** snapshot and version blobs are stored `gzip` (Node `zlib`) with `raw_bytes` recorded; `state_hash` is always over the uncompressed state so integrity checks do not depend on the codec. Update-log payloads stay raw (small).
- **Snapshots:** keep the latest `SNAPSHOT_KEEP` (default 3) per board; older snapshots are deleted after a newer one commits **and passes verification** (`crdt-design.md` §9). A version never relies on a snapshot row (it owns its blob).
- **Update log:** after a snapshot with `covered_sequence = N` commits, delete rows with `sequence <= N - UPDATE_TAIL_KEEP` (default 1,000 retained for debugging/catch-up). Never delete rows above the oldest retained snapshot's `covered_sequence`.
- **Versions:** keep the latest `VERSION_AUTO_KEEP` (default 50) auto checkpoints, all manual versions and all `restore_backup` versions until the board is deleted (ADR-0005). Skip creating a checkpoint if `state_hash` equals the previous version's.
- **Budgets:** log `board_storage_bytes` per board; warn at `BOARD_STORAGE_WARN_BYTES` (default 25 MB). Eval boards and data are purged after 7 days. Measure real snapshot size in spike S2 before sizing the managed database tier.
- **Jobs:** run retention in the compaction transaction boundary (after snapshot commit), never concurrently with a read that needs the rows.
