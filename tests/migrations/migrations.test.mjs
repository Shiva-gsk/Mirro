import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { applyMigrations } from "../../infra/migrations/apply.mjs";
import { createTestDatabase, queryFails, seedBoard, withTransaction } from "./helpers.mjs";

const { Pool } = pg;

const SYSTEM_USER_ID = "00000000-0000-4000-8000-000000000001";
const migrationFile = fileURLToPath(new URL("../../infra/migrations/001_initial.sql", import.meta.url));

const expectedColumns = {
  schema_migrations: ["version", "name", "checksum", "applied_at"],
  users: [
    "id",
    "email",
    "display_name",
    "password_hash",
    "is_guest",
    "is_system",
    "created_at",
    "updated_at",
  ],
  auth_tokens: [
    "id",
    "user_id",
    "token_hash",
    "kind",
    "board_id",
    "expires_at",
    "revoked_at",
    "created_at",
  ],
  workspaces: ["id", "name", "created_by", "created_at"],
  workspace_members: ["workspace_id", "user_id", "role", "joined_at"],
  boards: [
    "id",
    "workspace_id",
    "name",
    "created_by",
    "last_sequence",
    "created_at",
    "updated_at",
    "deleted_at",
  ],
  board_members: ["board_id", "user_id", "role", "added_by", "created_at"],
  board_share_links: [
    "id",
    "board_id",
    "token_hash",
    "role",
    "expires_at",
    "revoked_at",
    "created_by",
    "created_at",
  ],
  board_updates: [
    "id",
    "board_id",
    "update_id",
    "sequence",
    "payload",
    "origin",
    "actor_id",
    "created_at",
  ],
  board_snapshots: [
    "id",
    "board_id",
    "covered_sequence",
    "state",
    "encoding",
    "raw_bytes",
    "state_hash",
    "created_at",
    "created_by",
  ],
  board_versions: [
    "id",
    "board_id",
    "state",
    "encoding",
    "raw_bytes",
    "state_hash",
    "covered_sequence",
    "label",
    "kind",
    "created_by",
    "created_at",
  ],
  comments: [
    "id",
    "board_id",
    "object_id",
    "parent_comment_id",
    "author_id",
    "body",
    "resolved_at",
    "created_at",
    "updated_at",
  ],
  comment_mentions: ["comment_id", "mentioned_user_id", "created_at"],
  notifications: [
    "id",
    "user_id",
    "type",
    "resource_type",
    "resource_id",
    "payload",
    "read_at",
    "created_at",
  ],
  ai_jobs: [
    "id",
    "board_id",
    "requested_by",
    "kind",
    "status",
    "progress",
    "stage",
    "input",
    "proposal",
    "result",
    "apply_state",
    "claim_token",
    "claim_expires_at",
    "applied_via",
    "applied_at",
    "locked_by",
    "lock_expires_at",
    "cancel_requested",
    "error_code",
    "error_message",
    "idempotency_key",
    "attempts",
    "created_at",
    "started_at",
    "completed_at",
    "updated_at",
  ],
  audit_log: ["id", "board_id", "actor_id", "action", "payload", "created_at"],
};

let database;
let pool;

before(async () => {
  database = await createTestDatabase();
  const first = await applyMigrations({ connectionString: database.url });
  assert.deepEqual(first.applied, ["001_initial.sql"]);
  assert.deepEqual(first.skipped, []);
  pool = new Pool({ connectionString: database.url });
});

after(async () => {
  await pool?.end();
  await database?.drop();
});

test("applies migrations from empty and records a checksum", async () => {
  const checksum = createHash("sha256").update(readFileSync(migrationFile)).digest("hex");
  const row = await pool.query(
    "SELECT version, name, checksum, applied_at FROM schema_migrations WHERE version = '001_initial'",
  );
  assert.equal(row.rowCount, 1);
  assert.equal(row.rows[0].name, "001_initial.sql");
  assert.equal(row.rows[0].checksum, checksum);
  assert.ok(row.rows[0].applied_at instanceof Date);

  const again = await applyMigrations({ connectionString: database.url });
  assert.deepEqual(again.applied, []);
  assert.deepEqual(again.skipped, ["001_initial.sql"]);
});

test("creates every data-model table and column", async () => {
  const tables = await pool.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
  );
  const tableNames = new Set(tables.rows.map((row) => row.table_name));

  for (const table of Object.keys(expectedColumns)) {
    assert.ok(tableNames.has(table), `Missing table: ${table}`);
  }

  for (const [table, columns] of Object.entries(expectedColumns)) {
    const result = await pool.query(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
      [table],
    );
    const actual = new Set(result.rows.map((row) => row.column_name));
    for (const column of columns) {
      assert.ok(actual.has(column), `Missing column ${table}.${column}`);
    }
  }
});

test("seeds the fixed Mirro AI system user", async () => {
  const result = await pool.query("SELECT * FROM users WHERE id = $1", [SYSTEM_USER_ID]);
  assert.equal(result.rowCount, 1);
  const user = result.rows[0];
  assert.equal(user.display_name, "Mirro AI");
  assert.equal(user.email, null);
  assert.equal(user.password_hash, null);
  assert.equal(user.is_guest, false);
  assert.equal(user.is_system, true);
});

test("enforces case-insensitive unique emails and allows multiple null emails", async () => {
  await withTransaction(pool, async (client) => {
    const first = randomUUID();
    const second = randomUUID();
    const third = randomUUID();
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, 'Person@Example.com', 'Person One')",
      [first],
    );
    await client.query("INSERT INTO users (id, display_name) VALUES ($1, 'Guest One')", [second]);
    await client.query("INSERT INTO users (id, display_name) VALUES ($1, 'Guest Two')", [third]);

    const error = await queryFails(
      client,
      "INSERT INTO users (email, display_name) VALUES ('person@example.COM', 'Duplicate')",
    );
    assert.match(error.message, /unique|duplicate/i);
  });
});

test("enforces auth token hash, scope and kind rules", async () => {
  await withTransaction(pool, async (client) => {
    const { user, board } = await seedBoard(client);
    const sessionHash = randomBytes(32);
    const evalHash = randomBytes(32);

    await client.query(
      "INSERT INTO auth_tokens (user_id, token_hash, kind, board_id, expires_at) VALUES ($1, $2, 'session', NULL, now() + interval '7 days')",
      [user, sessionHash],
    );
    await client.query(
      "INSERT INTO auth_tokens (user_id, token_hash, kind, board_id, expires_at) VALUES ($1, $2, 'eval', $3, now() + interval '7 days')",
      [user, evalHash, board],
    );

    const duplicateHash = await queryFails(
      client,
      "INSERT INTO auth_tokens (user_id, token_hash, kind, board_id, expires_at) VALUES ($1, $2, 'session', NULL, now() + interval '7 days')",
      [user, sessionHash],
    );
    assert.match(duplicateHash.message, /unique|duplicate/i);

    const shortHash = await queryFails(
      client,
      "INSERT INTO auth_tokens (user_id, token_hash, kind, board_id, expires_at) VALUES ($1, $2, 'session', NULL, now() + interval '7 days')",
      [user, randomBytes(31)],
    );
    assert.match(shortHash.message, /auth_tokens_token_hash_check/);

    const badKind = await queryFails(
      client,
      "INSERT INTO auth_tokens (user_id, token_hash, kind, board_id, expires_at) VALUES ($1, $2, 'api', NULL, now() + interval '7 days')",
      [user, randomBytes(32)],
    );
    assert.match(badKind.message, /auth_tokens_kind_check/);

    const sessionWithBoard = await queryFails(
      client,
      "INSERT INTO auth_tokens (user_id, token_hash, kind, board_id, expires_at) VALUES ($1, $2, 'session', $3, now() + interval '7 days')",
      [user, randomBytes(32), board],
    );
    assert.match(sessionWithBoard.message, /auth_tokens_scope_check/);

    const evalWithoutBoard = await queryFails(
      client,
      "INSERT INTO auth_tokens (user_id, token_hash, kind, board_id, expires_at) VALUES ($1, $2, 'eval', NULL, now() + interval '7 days')",
      [user, randomBytes(32)],
    );
    assert.match(evalWithoutBoard.message, /auth_tokens_scope_check/);
  });
});

test("allows at most one owner per board and validates board roles", async () => {
  await withTransaction(pool, async (client) => {
    const { user, otherUser, board } = await seedBoard(client);
    await client.query(
      "INSERT INTO board_members (board_id, user_id, role, added_by) VALUES ($1, $2, 'owner', $2)",
      [board, user],
    );
    const secondOwner = await queryFails(
      client,
      "INSERT INTO board_members (board_id, user_id, role, added_by) VALUES ($1, $2, 'owner', $2)",
      [board, otherUser],
    );
    assert.match(secondOwner.message, /board_members_one_owner_idx/);

    await client.query(
      "INSERT INTO board_members (board_id, user_id, role, added_by) VALUES ($1, $2, 'editor', $2)",
      [board, otherUser],
    );

    const duplicateMember = await queryFails(
      client,
      "INSERT INTO board_members (board_id, user_id, role, added_by) VALUES ($1, $2, 'viewer', $2)",
      [board, otherUser],
    );
    assert.match(duplicateMember.message, /board_members_pkey/);

    const badRole = await queryFails(
      client,
      "INSERT INTO board_members (board_id, user_id, role, added_by) VALUES ($1, $3, 'admin', $2)",
      [board, user, otherUser],
    );
    assert.match(badRole.message, /board_members_role_check/);
  });
});

test("enforces board update sequence, dedupe and origin constraints", async () => {
  await withTransaction(pool, async (client) => {
    const { user, board } = await seedBoard(client);
    await client.query(
      "INSERT INTO board_updates (board_id, update_id, sequence, payload, origin, actor_id) VALUES ($1, 'update-1', 1, $2, 'repair', NULL)",
      [board, Buffer.from("a")],
    );
    await client.query(
      "INSERT INTO board_updates (board_id, update_id, sequence, payload, origin, actor_id) VALUES ($1, 'update-2', 2, $2, 'user', $3)",
      [board, Buffer.from("b"), user],
    );

    const duplicateSequence = await queryFails(
      client,
      "INSERT INTO board_updates (board_id, update_id, sequence, payload, origin) VALUES ($1, 'update-3', 2, $2, 'eval')",
      [board, Buffer.from("c")],
    );
    assert.match(duplicateSequence.message, /board_updates_board_sequence_key/);

    const duplicateUpdate = await queryFails(
      client,
      "INSERT INTO board_updates (board_id, update_id, sequence, payload, origin) VALUES ($1, 'update-1', 3, $2, 'eval')",
      [board, Buffer.from("c")],
    );
    assert.match(duplicateUpdate.message, /board_updates_board_update_key/);

    const zeroSequence = await queryFails(
      client,
      "INSERT INTO board_updates (board_id, update_id, sequence, payload, origin) VALUES ($1, 'update-4', 0, $2, 'eval')",
      [board, Buffer.from("c")],
    );
    assert.match(zeroSequence.message, /board_updates_sequence_check/);

    const badOrigin = await queryFails(
      client,
      "INSERT INTO board_updates (board_id, update_id, sequence, payload, origin) VALUES ($1, 'update-5', 4, $2, 'client')",
      [board, Buffer.from("c")],
    );
    assert.match(badOrigin.message, /board_updates_origin_check/);

    const nullPayload = await queryFails(
      client,
      "INSERT INTO board_updates (board_id, update_id, sequence, payload, origin) VALUES ($1, 'update-6', 5, NULL, 'eval')",
      [board],
    );
    assert.match(nullPayload.message, /null value|not-null/i);
  });
});

test("enforces snapshot/version encoding and retains a version after snapshots are removed", async () => {
  await withTransaction(pool, async (client) => {
    const { user, board } = await seedBoard(client);
    const state = Buffer.from("state");
    const snapshot = await client.query(
      "INSERT INTO board_snapshots (board_id, covered_sequence, state, encoding, raw_bytes, state_hash, created_by) VALUES ($1, 0, $2, 'raw', $3, 'hash', $4) RETURNING id",
      [board, state, state.length, user],
    );
    const version = await client.query(
      "INSERT INTO board_versions (board_id, state, encoding, raw_bytes, state_hash, covered_sequence, label, kind, created_by) VALUES ($1, $2, 'raw', $3, 'hash', 0, 'v1', 'manual', $4) RETURNING id",
      [board, state, state.length, user],
    );

    const badEncoding = await queryFails(
      client,
      "INSERT INTO board_snapshots (board_id, covered_sequence, state, encoding, raw_bytes, state_hash) VALUES ($1, 0, $2, 'zstd', 1, 'hash')",
      [board, state],
    );
    assert.match(badEncoding.message, /board_snapshots_encoding_check/);

    const negativeBytes = await queryFails(
      client,
      "INSERT INTO board_snapshots (board_id, covered_sequence, state, encoding, raw_bytes, state_hash) VALUES ($1, 0, $2, 'gzip', -1, 'hash')",
      [board, state],
    );
    assert.match(negativeBytes.message, /board_snapshots_raw_bytes_check/);

    const negativeSequence = await queryFails(
      client,
      "INSERT INTO board_snapshots (board_id, covered_sequence, state, encoding, raw_bytes, state_hash) VALUES ($1, -1, $2, 'gzip', 1, 'hash')",
      [board, state],
    );
    assert.match(negativeSequence.message, /board_snapshots_covered_sequence_check/);

    const badKind = await queryFails(
      client,
      "INSERT INTO board_versions (board_id, state, encoding, raw_bytes, state_hash, kind) VALUES ($1, $2, 'gzip', 1, 'hash', 'auto')",
      [board, state],
    );
    assert.match(badKind.message, /board_versions_kind_check/);

    const tooLongLabel = await queryFails(
      client,
      "INSERT INTO board_versions (board_id, state, encoding, raw_bytes, state_hash, kind, label) VALUES ($1, $2, 'gzip', 1, 'hash', 'manual', $3)",
      [board, state, "x".repeat(101)],
    );
    assert.match(tooLongLabel.message, /board_versions_label_check/);

    await client.query("DELETE FROM board_snapshots WHERE id = $1", [snapshot.rows[0].id]);
    const retained = await client.query("SELECT id FROM board_versions WHERE id = $1", [
      version.rows[0].id,
    ]);
    assert.equal(retained.rowCount, 1);
  });
});

test("enforces comment, mention and notification constraints", async () => {
  await withTransaction(pool, async (client) => {
    const { user, otherUser, board } = await seedBoard(client);
    const comment = await client.query(
      "INSERT INTO comments (board_id, object_id, author_id, body) VALUES ($1, 'object-123', $2, $3) RETURNING id",
      [board, user, "a".repeat(4000)],
    );
    const reply = await client.query(
      "INSERT INTO comments (board_id, parent_comment_id, author_id, body) VALUES ($1, $2, $3, 'reply') RETURNING id",
      [board, comment.rows[0].id, otherUser],
    );

    const tooLong = await queryFails(
      client,
      "INSERT INTO comments (board_id, author_id, body) VALUES ($1, $2, $3)",
      [board, user, "a".repeat(4001)],
    );
    assert.match(tooLong.message, /comments_body_check/);

    const empty = await queryFails(
      client,
      "INSERT INTO comments (board_id, author_id, body) VALUES ($1, $2, '')",
      [board, user],
    );
    assert.match(empty.message, /comments_body_check/);

    await client.query(
      "INSERT INTO comment_mentions (comment_id, mentioned_user_id) VALUES ($1, $2)",
      [reply.rows[0].id, user],
    );
    const duplicateMention = await queryFails(
      client,
      "INSERT INTO comment_mentions (comment_id, mentioned_user_id) VALUES ($1, $2)",
      [reply.rows[0].id, user],
    );
    assert.match(duplicateMention.message, /comment_mentions_pkey/);

    const notification = await client.query(
      "INSERT INTO notifications (user_id, type, resource_type, resource_id) VALUES ($1, 'mention', 'comment', $2) RETURNING payload, read_at",
      [user, reply.rows[0].id],
    );
    assert.deepEqual(notification.rows[0].payload, {});
    assert.equal(notification.rows[0].read_at, null);

    const duplicateNotification = await queryFails(
      client,
      "INSERT INTO notifications (user_id, type, resource_type, resource_id) VALUES ($1, 'mention', 'comment', $2)",
      [user, reply.rows[0].id],
    );
    assert.match(duplicateNotification.message, /notifications_dedupe_key/);

    const badType = await queryFails(
      client,
      "INSERT INTO notifications (user_id, type, resource_type, resource_id) VALUES ($1, 'reminder', 'board', $2)",
      [user, board],
    );
    assert.match(badType.message, /notifications_type_check/);

    await client.query("DELETE FROM comments WHERE id = $1", [comment.rows[0].id]);
    const replies = await client.query("SELECT count(*)::int AS count FROM comments WHERE id = $1", [
      reply.rows[0].id,
    ]);
    const mentions = await client.query(
      "SELECT count(*)::int AS count FROM comment_mentions WHERE comment_id = $1",
      [reply.rows[0].id],
    );
    assert.equal(replies.rows[0].count, 0);
    assert.equal(mentions.rows[0].count, 0);
  });
});

test("enforces ai_jobs defaults, state checks and idempotency keys", async () => {
  await withTransaction(pool, async (client) => {
    const { user, otherUser, workspace, board } = await seedBoard(client);
    const otherBoard = randomUUID();
    await client.query(
      "INSERT INTO boards (id, workspace_id, name, created_by) VALUES ($1, $2, 'Second board', $3)",
      [otherBoard, workspace, user],
    );

    const job = await client.query(
      "INSERT INTO ai_jobs (board_id, requested_by, kind, input) VALUES ($1, $2, 'cluster', '{}'::jsonb) RETURNING *",
      [board, user],
    );
    const created = job.rows[0];
    assert.equal(created.status, "queued");
    assert.equal(created.progress, 0);
    assert.equal(created.apply_state, "none");
    assert.equal(created.cancel_requested, false);
    assert.equal(created.attempts, 0);
    assert.equal(created.idempotency_key, null);
    assert.equal(created.result, null);
    assert.equal(created.locked_by, null);
    assert.equal(created.claim_token, null);

    await client.query(
      "INSERT INTO ai_jobs (board_id, requested_by, kind, input, idempotency_key) VALUES ($1, $2, 'diagram', '{}'::jsonb, 'key-1')",
      [board, user],
    );
    const duplicateKey = await queryFails(
      client,
      "INSERT INTO ai_jobs (board_id, requested_by, kind, input, idempotency_key) VALUES ($1, $2, 'summary', '{}'::jsonb, 'key-1')",
      [board, user],
    );
    assert.match(duplicateKey.message, /ai_jobs_idempotency_key/);

    await client.query(
      "INSERT INTO ai_jobs (board_id, requested_by, kind, input, idempotency_key) VALUES ($1, $2, 'summary', '{}'::jsonb, 'key-1')",
      [otherBoard, user],
    );
    await client.query(
      "INSERT INTO ai_jobs (board_id, requested_by, kind, input, idempotency_key) VALUES ($1, $2, 'summary', '{}'::jsonb, 'key-1')",
      [board, otherUser],
    );
    await client.query(
      "INSERT INTO ai_jobs (board_id, requested_by, kind, input) VALUES ($1, $2, 'critique', '{}'::jsonb)",
      [board, user],
    );

    const cases = [
      ["kind", "unknown"],
      ["status", "pending"],
      ["progress", 101],
      ["apply_state", "done"],
      ["applied_via", "worker"],
      ["attempts", -1],
    ];
    for (const [column, value] of cases) {
      const sql =
        column === "kind"
          ? "INSERT INTO ai_jobs (board_id, requested_by, input, kind) VALUES ($1, $2, '{}'::jsonb, $3)"
          : `INSERT INTO ai_jobs (board_id, requested_by, kind, input, ${column}) VALUES ($1, $2, 'cluster', '{}'::jsonb, $3)`;
      const error = await queryFails(client, sql, [board, user, value]);
      assert.match(error.message, new RegExp(`ai_jobs_${column}_check`), `expected ${column} check`);
    }
  });
});

test("cascades board-owned rows while retaining the audit log", async () => {
  await withTransaction(pool, async (client) => {
    const { user, board } = await seedBoard(client);
    await client.query(
      "INSERT INTO board_members (board_id, user_id, role, added_by) VALUES ($1, $2, 'owner', $2)",
      [board, user],
    );
    await client.query(
      "INSERT INTO board_share_links (board_id, token_hash, role, created_by) VALUES ($1, $2, 'editor', $3)",
      [board, randomBytes(32), user],
    );
    const evalToken = await client.query(
      "INSERT INTO auth_tokens (user_id, token_hash, kind, board_id, expires_at) VALUES ($1, $2, 'eval', $3, now() + interval '7 days') RETURNING id",
      [user, randomBytes(32), board],
    );
    const sessionToken = await client.query(
      "INSERT INTO auth_tokens (user_id, token_hash, kind, board_id, expires_at) VALUES ($1, $2, 'session', NULL, now() + interval '7 days') RETURNING id",
      [user, randomBytes(32)],
    );
    await client.query(
      "INSERT INTO board_updates (board_id, update_id, sequence, payload, origin) VALUES ($1, 'u1', 1, $2, 'eval')",
      [board, Buffer.from("x")],
    );
    await client.query(
      "INSERT INTO board_snapshots (board_id, covered_sequence, state, encoding, raw_bytes, state_hash) VALUES ($1, 1, $2, 'raw', 1, 'hash')",
      [board, Buffer.from("x")],
    );
    await client.query(
      "INSERT INTO board_versions (board_id, state, encoding, raw_bytes, state_hash, kind) VALUES ($1, $2, 'raw', 1, 'hash', 'checkpoint')",
      [board, Buffer.from("x")],
    );
    const comment = await client.query(
      "INSERT INTO comments (board_id, author_id, body) VALUES ($1, $2, 'hello') RETURNING id",
      [board, user],
    );
    await client.query(
      "INSERT INTO comment_mentions (comment_id, mentioned_user_id) VALUES ($1, $2)",
      [comment.rows[0].id, user],
    );
    await client.query(
      "INSERT INTO ai_jobs (board_id, requested_by, kind, input) VALUES ($1, $2, 'summary', '{}'::jsonb)",
      [board, user],
    );
    const audit = await client.query(
      "INSERT INTO audit_log (board_id, actor_id, action) VALUES ($1, $2, 'board.delete') RETURNING id",
      [board, user],
    );
    await client.query(
      "INSERT INTO notifications (user_id, type, resource_type, resource_id) VALUES ($1, 'comment', 'comment', $2)",
      [user, comment.rows[0].id],
    );

    await client.query("DELETE FROM boards WHERE id = $1", [board]);

    for (const table of [
      "board_members",
      "board_share_links",
      "board_updates",
      "board_snapshots",
      "board_versions",
      "comments",
      "comment_mentions",
      "ai_jobs",
    ]) {
      const result = await client.query(`SELECT count(*)::int AS count FROM ${table}`);
      assert.equal(result.rows[0].count, 0, `${table} should cascade on board delete`);
    }

    const remainingEvalToken = await client.query("SELECT count(*)::int AS count FROM auth_tokens WHERE id = $1", [
      evalToken.rows[0].id,
    ]);
    const remainingSessionToken = await client.query(
      "SELECT count(*)::int AS count FROM auth_tokens WHERE id = $1",
      [sessionToken.rows[0].id],
    );
    assert.equal(remainingEvalToken.rows[0].count, 0);
    assert.equal(remainingSessionToken.rows[0].count, 1);

    const auditAfter = await client.query("SELECT board_id, actor_id, action FROM audit_log WHERE id = $1", [
      audit.rows[0].id,
    ]);
    assert.equal(auditAfter.rowCount, 1);
    assert.equal(auditAfter.rows[0].board_id, null);
    assert.equal(auditAfter.rows[0].actor_id, user);
    assert.equal(auditAfter.rows[0].action, "board.delete");

    const notificationAfter = await client.query(
      "SELECT count(*)::int AS count FROM notifications WHERE user_id = $1",
      [user],
    );
    assert.equal(notificationAfter.rows[0].count, 1);
  });
});

test("creates the documented indexes", async () => {
  const expected = {
    boards_workspace_updated_idx: "boards",
    boards_created_by_idx: "boards",
    workspaces_created_by_idx: "workspaces",
    workspace_members_user_id_idx: "workspace_members",
    board_members_user_board_idx: "board_members",
    board_members_one_owner_idx: "board_members",
    board_members_added_by_idx: "board_members",
    board_share_links_board_id_idx: "board_share_links",
    board_share_links_created_by_idx: "board_share_links",
    auth_tokens_user_id_idx: "auth_tokens",
    auth_tokens_board_id_idx: "auth_tokens",
    board_updates_actor_id_idx: "board_updates",
    board_snapshots_board_covered_idx: "board_snapshots",
    board_snapshots_created_by_idx: "board_snapshots",
    board_versions_board_created_idx: "board_versions",
    board_versions_created_by_idx: "board_versions",
    comments_board_object_created_idx: "comments",
    comments_parent_comment_id_idx: "comments",
    comments_author_id_idx: "comments",
    comment_mentions_user_id_idx: "comment_mentions",
    notifications_user_read_created_idx: "notifications",
    ai_jobs_board_created_idx: "ai_jobs",
    ai_jobs_status_created_idx: "ai_jobs",
    ai_jobs_requested_by_idx: "ai_jobs",
    audit_log_board_created_idx: "audit_log",
    audit_log_actor_id_idx: "audit_log",
  };

  const result = await pool.query(
    "SELECT indexname, tablename, indexdef FROM pg_indexes WHERE schemaname = 'public'",
  );
  const byName = new Map(result.rows.map((row) => [row.indexname, row]));

  for (const [name, table] of Object.entries(expected)) {
    const row = byName.get(name);
    assert.ok(row, `Missing index ${name}`);
    assert.equal(row.tablename, table);
  }

  assert.match(byName.get("boards_workspace_updated_idx").indexdef, /workspace_id, updated_at DESC/);
  assert.match(byName.get("board_members_one_owner_idx").indexdef, /UNIQUE.*WHERE.*owner/);
  assert.match(byName.get("ai_jobs_status_created_idx").indexdef, /status, created_at/);
  assert.match(byName.get("notifications_user_read_created_idx").indexdef, /user_id, read_at, created_at DESC/);
});

test("grants mirro_ai least-privilege table access", async () => {
  const role = await pool.query(
    "SELECT rolsuper, rolcreatedb, rolcreaterole, rolcanlogin, rolinherit, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = 'mirro_ai'",
  );
  assert.equal(role.rowCount, 1);
  const attributes = role.rows[0];
  assert.equal(attributes.rolsuper, false);
  assert.equal(attributes.rolcreatedb, false);
  assert.equal(attributes.rolcreaterole, false);
  assert.equal(attributes.rolcanlogin, true);
  assert.equal(attributes.rolinherit, false);
  assert.equal(attributes.rolreplication, false);
  assert.equal(attributes.rolbypassrls, false);

  const allowed = {
    boards: ["SELECT"],
    board_snapshots: ["SELECT"],
    board_updates: ["SELECT"],
    board_members: ["SELECT"],
    ai_jobs: ["SELECT", "UPDATE"],
  };
  const deniedTables = [
    "users",
    "auth_tokens",
    "workspaces",
    "workspace_members",
    "board_share_links",
    "board_versions",
    "comments",
    "comment_mentions",
    "notifications",
    "audit_log",
    "schema_migrations",
  ];

  for (const [table, allowedPrivileges] of Object.entries(allowed)) {
    for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
      const result = await pool.query("SELECT has_table_privilege('mirro_ai', $1, $2) AS allowed", [
        table,
        privilege,
      ]);
      const expected = allowedPrivileges.includes(privilege);
      assert.equal(result.rows[0].allowed, expected, `${table} ${privilege}`);
    }
  }

  for (const table of deniedTables) {
    for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
      const result = await pool.query("SELECT has_table_privilege('mirro_ai', $1, $2) AS allowed", [
        table,
        privilege,
      ]);
      assert.equal(result.rows[0].allowed, false, `${table} ${privilege} should be denied`);
    }
    const schemaUsage = await pool.query(
      "SELECT has_schema_privilege('mirro_ai', 'public', 'USAGE') AS usage",
    );
    assert.equal(schemaUsage.rows[0].usage, true);
  }
});

test("mirro_ai can read allowed tables and update ai_jobs but is denied elsewhere", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE mirro_ai");

    await client.query("SELECT count(*) FROM boards");
    await client.query("SELECT count(*) FROM board_snapshots");
    await client.query("SELECT count(*) FROM board_updates");
    await client.query("SELECT count(*) FROM board_members");
    await client.query("SELECT count(*) FROM ai_jobs");
    await client.query("UPDATE ai_jobs SET updated_at = updated_at WHERE false");

    for (const statement of [
      "SELECT count(*) FROM users",
      "SELECT count(*) FROM auth_tokens",
      "SELECT count(*) FROM comments",
      "SELECT count(*) FROM notifications",
      "UPDATE boards SET name = name WHERE false",
      "DELETE FROM ai_jobs WHERE false",
      "INSERT INTO ai_jobs (board_id, requested_by, kind, input) VALUES (gen_random_uuid(), gen_random_uuid(), 'summary', '{}'::jsonb)",
    ]) {
      await client.query("SAVEPOINT denied");
      let error = null;
      try {
        await client.query(statement);
      } catch (caught) {
        error = caught;
      }
      await client.query("ROLLBACK TO SAVEPOINT denied");
      assert.ok(error, `Expected permission failure: ${statement}`);
      assert.match(error.message, /permission denied/);
    }
  } finally {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction may already be closed.
    }
    client.release();
  }
});

test("rolls back a failed migration and does not record it", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "mirro-migrations-"));
  try {
    writeFileSync(
      path.join(directory, "900_runner_probe.sql"),
      "CREATE TABLE runner_probe_ok (id integer);\n",
    );
    writeFileSync(
      path.join(directory, "901_runner_fail.sql"),
      "CREATE TABLE runner_probe_bad (id integer);\nSELECT 1 / 0;\n",
    );

    await assert.rejects(
      applyMigrations({ connectionString: database.url, migrationsDir: directory }),
      /division by zero/i,
    );

    const ok = await pool.query("SELECT to_regclass('public.runner_probe_ok') AS table_name");
    const bad = await pool.query("SELECT to_regclass('public.runner_probe_bad') AS table_name");
    assert.equal(ok.rows[0].table_name, "runner_probe_ok");
    assert.equal(bad.rows[0].table_name, null);

    const applied = await pool.query(
      "SELECT version FROM schema_migrations WHERE version IN ('900_runner_probe', '901_runner_fail') ORDER BY version",
    );
    assert.deepEqual(
      applied.rows.map((row) => row.version),
      ["900_runner_probe"],
    );
  } finally {
    await pool.query("DROP TABLE IF EXISTS runner_probe_ok");
    await pool.query("DROP TABLE IF EXISTS runner_probe_bad");
    await pool.query(
      "DELETE FROM schema_migrations WHERE version IN ('900_runner_probe', '901_runner_fail')",
    );
    rmSync(directory, { recursive: true, force: true });
  }
});

test("rejects a modified already-applied migration", async () => {
  const original = await pool.query(
    "SELECT checksum FROM schema_migrations WHERE version = '001_initial'",
  );
  const checksum = original.rows[0].checksum;
  try {
    await pool.query(
      "UPDATE schema_migrations SET checksum = $1 WHERE version = '001_initial'",
      ["0".repeat(64)],
    );
    await assert.rejects(
      applyMigrations({ connectionString: database.url }),
      /001_initial\.sql.*checksum|modified/i,
    );
  } finally {
    await pool.query(
      "UPDATE schema_migrations SET checksum = $1 WHERE version = '001_initial'",
      [checksum],
    );
  }
});
