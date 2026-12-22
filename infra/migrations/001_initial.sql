-- 001_initial.sql — Mirro initial PostgreSQL schema (data-model.md v4).
-- Forward-only: every table, role and seed required by docs/data-model.md.

CREATE EXTENSION IF NOT EXISTS citext;

-- ---------------------------------------------------------------------------
-- Identity and access
-- ---------------------------------------------------------------------------

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext UNIQUE,
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 80),
  password_hash text,
  is_guest boolean NOT NULL DEFAULT false,
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_system_not_guest_check CHECK (NOT (is_system AND is_guest))
);

-- Fixed system user "Mirro AI", author of AI comments (data-model.md §2).
INSERT INTO users (id, email, display_name, password_hash, is_guest, is_system)
VALUES ('00000000-0000-4000-8000-000000000001', NULL, 'Mirro AI', NULL, false, true)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX workspaces_created_by_idx ON workspaces (created_by);

CREATE TABLE workspace_members (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);

CREATE INDEX workspace_members_user_id_idx ON workspace_members (user_id, workspace_id);

CREATE TABLE boards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  created_by uuid NOT NULL REFERENCES users(id),
  last_sequence bigint NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE INDEX boards_workspace_updated_idx ON boards (workspace_id, updated_at DESC);
CREATE INDEX boards_created_by_idx ON boards (created_by);

CREATE TABLE board_members (
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'editor', 'commenter', 'viewer')),
  added_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (board_id, user_id)
);

-- At most one owner per board; ownership transfer is transactional (data-model.md §2).
CREATE UNIQUE INDEX board_members_one_owner_idx
  ON board_members (board_id)
  WHERE role = 'owner';
CREATE INDEX board_members_user_board_idx ON board_members (user_id, board_id);
CREATE INDEX board_members_added_by_idx ON board_members (added_by);

CREATE TABLE board_share_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  role text NOT NULL CHECK (role IN ('editor', 'commenter', 'viewer')),
  expires_at timestamptz,
  revoked_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX board_share_links_board_id_idx ON board_share_links (board_id);
CREATE INDEX board_share_links_created_by_idx ON board_share_links (created_by);

CREATE TABLE auth_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  kind text NOT NULL CHECK (kind IN ('session', 'eval')),
  board_id uuid REFERENCES boards(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_tokens_scope_check CHECK (
    (kind = 'session' AND board_id IS NULL)
    OR (kind = 'eval' AND board_id IS NOT NULL)
  )
);

CREATE INDEX auth_tokens_user_id_idx ON auth_tokens (user_id);
CREATE INDEX auth_tokens_board_id_idx ON auth_tokens (board_id);

-- ---------------------------------------------------------------------------
-- CRDT persistence
-- ---------------------------------------------------------------------------

CREATE TABLE board_updates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  update_id text NOT NULL,
  sequence bigint NOT NULL CHECK (sequence > 0),
  payload bytea NOT NULL,
  origin text NOT NULL CHECK (origin IN ('user', 'ai', 'restore', 'eval', 'repair')),
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT board_updates_board_sequence_key UNIQUE (board_id, sequence),
  CONSTRAINT board_updates_board_update_key UNIQUE (board_id, update_id)
);

CREATE INDEX board_updates_actor_id_idx ON board_updates (actor_id) WHERE actor_id IS NOT NULL;

CREATE TABLE board_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  covered_sequence bigint NOT NULL CHECK (covered_sequence >= 0),
  state bytea NOT NULL,
  encoding text NOT NULL CHECK (encoding IN ('raw', 'gzip')),
  raw_bytes integer NOT NULL CHECK (raw_bytes >= 0),
  state_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX board_snapshots_board_covered_idx
  ON board_snapshots (board_id, covered_sequence DESC);
CREATE INDEX board_snapshots_created_by_idx
  ON board_snapshots (created_by)
  WHERE created_by IS NOT NULL;

CREATE TABLE board_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  state bytea NOT NULL,
  encoding text NOT NULL CHECK (encoding IN ('raw', 'gzip')),
  raw_bytes integer NOT NULL CHECK (raw_bytes >= 0),
  state_hash text NOT NULL,
  covered_sequence bigint NOT NULL DEFAULT 0 CHECK (covered_sequence >= 0),
  label text CHECK (label IS NULL OR char_length(label) BETWEEN 1 AND 100),
  kind text NOT NULL CHECK (kind IN ('checkpoint', 'manual', 'restore_backup')),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX board_versions_board_created_idx
  ON board_versions (board_id, created_at DESC);
CREATE INDEX board_versions_created_by_idx
  ON board_versions (created_by)
  WHERE created_by IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Collaboration
-- ---------------------------------------------------------------------------

CREATE TABLE comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  object_id text,
  parent_comment_id uuid REFERENCES comments(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users(id),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX comments_board_object_created_idx ON comments (board_id, object_id, created_at);
CREATE INDEX comments_parent_comment_id_idx
  ON comments (parent_comment_id)
  WHERE parent_comment_id IS NOT NULL;
CREATE INDEX comments_author_id_idx ON comments (author_id);

CREATE TABLE comment_mentions (
  comment_id uuid NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  mentioned_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, mentioned_user_id)
);

CREATE INDEX comment_mentions_user_id_idx ON comment_mentions (mentioned_user_id);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('mention', 'comment', 'share', 'ai_done')),
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notifications_dedupe_key UNIQUE (user_id, type, resource_type, resource_id)
);

CREATE INDEX notifications_user_read_created_idx
  ON notifications (user_id, read_at, created_at DESC);

-- ---------------------------------------------------------------------------
-- AI
-- ---------------------------------------------------------------------------

CREATE TABLE ai_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('cluster', 'diagram', 'summary', 'critique')),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  progress smallint NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  stage text,
  input jsonb NOT NULL,
  proposal jsonb,
  result jsonb,
  apply_state text NOT NULL DEFAULT 'none'
    CHECK (apply_state IN (
      'none', 'pending', 'claimed', 'server_applying', 'applied', 'reverted', 'skipped', 'failed'
    )),
  claim_token uuid,
  claim_expires_at timestamptz,
  applied_via text CHECK (applied_via IS NULL OR applied_via IN ('client', 'server')),
  applied_at timestamptz,
  locked_by text,
  lock_expires_at timestamptz,
  cancel_requested boolean NOT NULL DEFAULT false,
  error_code text,
  error_message text,
  idempotency_key text,
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- NULL keys bypass dedupe (PostgreSQL UNIQUE treats NULLs as distinct).
  CONSTRAINT ai_jobs_idempotency_key UNIQUE (requested_by, board_id, idempotency_key)
);

CREATE INDEX ai_jobs_board_created_idx ON ai_jobs (board_id, created_at DESC);
CREATE INDEX ai_jobs_status_created_idx ON ai_jobs (status, created_at);
CREATE INDEX ai_jobs_requested_by_idx ON ai_jobs (requested_by);

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------

CREATE TABLE audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id uuid REFERENCES boards(id) ON DELETE SET NULL,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_log_board_created_idx ON audit_log (board_id, created_at DESC);
CREATE INDEX audit_log_actor_id_idx ON audit_log (actor_id) WHERE actor_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Least-privilege AI worker role (ADR-0003)
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  -- Roles are cluster-global while migrations run per database, so skip if it already exists.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mirro_ai') THEN
    CREATE ROLE mirro_ai LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO mirro_ai', current_database());
END
$$;

GRANT USAGE ON SCHEMA public TO mirro_ai;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM mirro_ai;

GRANT SELECT ON TABLE boards, board_snapshots, board_updates, board_members TO mirro_ai;
GRANT SELECT, UPDATE ON TABLE ai_jobs TO mirro_ai;
