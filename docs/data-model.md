# Mirro — Data Model

## 1. Conventions
- PostgreSQL is the durable metadata and CRDT persistence store.
- UUID primary keys unless otherwise stated.
- All timestamps are UTC `timestamptz`.
- Foreign keys and indexes are mandatory for relational integrity.
- Secrets and share tokens are never stored in plaintext.
- Board object state is stored in Yjs snapshots/updates; relational tables do not become a competing object store.

## 2. Entities

### users
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| email | citext unique | normalized |
| display_name | text | bounded |
| password_hash / auth_provider fields | text | depends on auth implementation |
| created_at | timestamptz | |
| updated_at | timestamptz | |

### workspaces
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| name | text | |
| created_by | uuid FK users | |
| created_at | timestamptz | |

### workspace_members
| Column | Type | Notes |
|---|---|---|
| workspace_id | uuid FK | composite PK |
| user_id | uuid FK | composite PK |
| role | text | workspace-level admin/member if needed |
| joined_at | timestamptz | |

Board roles are stored separately because a workspace member may have different board permissions.

### boards
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| workspace_id | uuid FK | |
| name | text | |
| created_by | uuid FK users | |
| schema_version | integer | |
| created_at | timestamptz | |
| updated_at | timestamptz | |
| deleted_at | timestamptz nullable | soft delete |

### board_members
| Column | Type | Notes |
|---|---|---|
| board_id | uuid FK | composite PK |
| user_id | uuid FK | composite PK |
| role | owner/editor/commenter/viewer | |
| added_by | uuid FK users | |
| created_at | timestamptz | |

Constraint: exactly one active owner per board initially. Ownership transfer must be transactional.

### board_share_links
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| board_id | uuid FK | |
| token_hash | bytea unique | hash of random token |
| role | editor/commenter/viewer | owner links prohibited |
| expires_at | timestamptz nullable | |
| revoked_at | timestamptz nullable | |
| created_by | uuid FK users | |
| created_at | timestamptz | |

### board_updates
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | update record ID |
| board_id | uuid FK | |
| update_id | text | deduplication key |
| sequence | bigint | per-board monotonic sequence |
| payload | bytea | encoded Yjs update |
| origin | text | user/ai/restore/eval |
| actor_id | uuid nullable | |
| created_at | timestamptz | |

Unique indexes: `(board_id, sequence)` and `(board_id, update_id)`.

### board_snapshots
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| board_id | uuid FK | |
| covered_sequence | bigint | update log checkpoint |
| state | bytea | encoded Yjs state |
| state_hash | text | integrity/debugging |
| created_at | timestamptz | |
| created_by | uuid nullable | compactor/system |

Index `(board_id, covered_sequence DESC)`.

### board_versions
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| board_id | uuid FK | |
| snapshot_id | uuid nullable FK | |
| covered_sequence | bigint | |
| label | text nullable | |
| created_by | uuid FK users | |
| created_at | timestamptz | |
| kind | text | checkpoint/manual/restore |

A version must reference a reproducible state. If it references a sequence, the required updates must be retained.

### comments
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| board_id | uuid FK | |
| object_id | text nullable | CRDT object ID |
| parent_comment_id | uuid nullable FK comments | thread |
| author_id | uuid FK users | |
| body | text | bounded |
| resolved_at | timestamptz nullable | |
| created_at | timestamptz | |
| updated_at | timestamptz | |

### comment_mentions
| Column | Type | Notes |
|---|---|---|
| comment_id | uuid FK | composite PK |
| mentioned_user_id | uuid FK | composite PK |
| created_at | timestamptz | |

### notifications
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| user_id | uuid FK | |
| type | text | mention/comment/share |
| resource_id | uuid/text | |
| payload | jsonb | minimal display metadata |
| read_at | timestamptz nullable | |
| created_at | timestamptz | |

### ai_jobs
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| board_id | uuid FK | |
| requested_by | uuid FK users | |
| kind | cluster/diagram/summary | |
| status | queued/running/succeeded/failed/cancelled | |
| input | jsonb | validated request |
| result | jsonb nullable | validated proposal/result |
| base_sequence | bigint nullable | staleness context |
| progress | smallint | 0–100 |
| error_code | text nullable | safe code |
| error_message | text nullable | safe message |
| idempotency_key | text | unique per requester/scope |
| created_at | timestamptz | |
| started_at | timestamptz nullable | |
| completed_at | timestamptz nullable | |

## 3. Board object schema

Canonical logical TypeScript shape:

```ts
type BoardObjectType =
  | "sticky" | "rect" | "ellipse"
  | "text" | "connector" | "frame";

interface BoardObject {
  id: string;
  type: BoardObjectType;
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  style?: {
    fill?: string;
    stroke?: string;
    strokeWidth?: number;
    fontSize?: number;
    fontFamily?: string;
    textColor?: string;
    cornerRadius?: number;
  };
  parentId?: string;
  sourceId?: string;
  targetId?: string;
  sourceAnchor?: string;
  targetAnchor?: string;
  createdBy: string;
  createdAt: number;
  updatedBy: string;
  updatedAt: number;
}
```

The test hook requires `id`, `type`, `x`, `y`, `w`, `h`, and `text` where applicable. Extra fields may be returned but must not break the required response shape.

### Validation defaults
- Coordinates: finite numbers within an agreed world-coordinate limit, initially ±1,000,000.
- Width/height: finite, positive, initially max 100,000.
- Text: max 20,000 Unicode characters for object text; lower limits may apply per type.
- Object type: exact enum only.
- Style: allowlisted keys and validated values.
- Unknown fields: reject or strip consistently; document the choice.
- Connectors: source/target references must be valid or explicitly dangling.
- Frame parent: must exist and cannot create a cycle.

## 4. Indexing
- `boards(workspace_id, updated_at DESC)`
- `board_members(user_id, board_id)`
- `board_updates(board_id, sequence)`
- `board_snapshots(board_id, covered_sequence DESC)`
- `comments(board_id, object_id, created_at)`
- `notifications(user_id, read_at, created_at DESC)`
- `ai_jobs(board_id, created_at DESC)`
- Unique idempotency index on appropriate AI job scope.

## 5. Migration rules
- Every schema change has a migration.
- Migrations must be safe to run more than once where tooling permits.
- Use expand/contract for breaking schema changes.
- Do not delete old update records until snapshot and version retention guarantees are satisfied.
