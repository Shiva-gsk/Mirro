import { createHash } from "node:crypto";
import WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildApp } from "../src/app.js";
import { runMigrations } from "../src/migrations.js";
import {
  createRealtime,
  isRealtimeRoleReadOnly,
  resolveRealtimeContext,
} from "../src/realtime/server.js";
import { createPool, createTestDatabase, type TestDatabase } from "./helpers/db.js";

let database: TestDatabase;
let pool: ReturnType<typeof createPool>;
let boardId: string;
let editorToken: string;
let viewerToken: string;

beforeAll(async () => {
  database = await createTestDatabase();
  await runMigrations({ connectionString: database.url });
  pool = createPool(database.url);

  const editor = await pool.query(
    `INSERT INTO users (display_name)
     VALUES ('Realtime Editor')
     RETURNING id`,
  );
  const viewer = await pool.query(
    `INSERT INTO users (display_name)
     VALUES ('Realtime Viewer')
     RETURNING id`,
  );
  const editorId = editor.rows[0].id as string;
  const viewerId = viewer.rows[0].id as string;

  const workspace = await pool.query(
    `INSERT INTO workspaces (name, created_by)
     VALUES ('Realtime Test', $1)
     RETURNING id`,
    [editorId],
  );
  const workspaceId = workspace.rows[0].id as string;
  const board = await pool.query(
    `INSERT INTO boards (workspace_id, name, created_by)
     VALUES ($1, 'Realtime Test', $2)
     RETURNING id`,
    [workspaceId, editorId],
  );
  boardId = board.rows[0].id as string;

  await pool.query(
    `INSERT INTO board_members (board_id, user_id, role, added_by)
     VALUES ($1, $2, 'editor', $2), ($1, $3, 'viewer', $2)`,
    [boardId, editorId, viewerId],
  );

  editorToken = "realtime-editor-token";
  viewerToken = "realtime-viewer-token";
  await pool.query(
    `INSERT INTO auth_tokens (user_id, token_hash, kind, board_id, expires_at)
     VALUES ($1, $2, 'eval', $3, now() + interval '1 hour'),
            ($4, $5, 'eval', $3, now() + interval '1 hour')`,
    [
      editorId,
      Buffer.from(createHash("sha256").update(editorToken).digest()),
      boardId,
      viewerId,
      Buffer.from(createHash("sha256").update(viewerToken).digest()),
    ],
  );
});

afterAll(async () => {
  await database.drop();
});

describe("production realtime server", () => {
  it("resolves editor and viewer roles with server-authoritative read-only policy", async () => {
    const editor = await resolveRealtimeContext(pool, boardId, editorToken);
    const viewer = await resolveRealtimeContext(pool, boardId, viewerToken);
    const invalid = await resolveRealtimeContext(pool, boardId, "invalid-token");

    expect(editor).toMatchObject({ boardId, role: "editor", kind: "connection" });
    expect(viewer).toMatchObject({ boardId, role: "viewer", kind: "connection" });
    expect(invalid).toBeUndefined();
    expect(isRealtimeRoleReadOnly("owner")).toBe(false);
    expect(isRealtimeRoleReadOnly("editor")).toBe(false);
    expect(isRealtimeRoleReadOnly("commenter")).toBe(true);
    expect(isRealtimeRoleReadOnly("viewer")).toBe(true);
  });

  it("attaches to Fastify and accepts an allowed raw WebSocket upgrade", async () => {
    const config = loadConfig({
      DATABASE_URL: database.url,
      DATABASE_URL_WORKER: database.url,
      PROCESS_ROLE: "api",
      ALLOWED_ORIGINS: "http://127.0.0.1",
    });
    const app = buildApp({ config, pool });
    const realtime = createRealtime({ pool, config });
    await app.listen({ port: 0, host: "127.0.0.1" });
    realtime.attach(app.server);

    const address = app.server.address();
    if (!address || typeof address === "string") {
      throw new Error("Realtime test server has no TCP address");
    }

    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/realtime`);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("open", () => resolve());
        socket.once("error", reject);
      });
      expect(realtime.stats().documents).toBeGreaterThanOrEqual(0);
    } finally {
      socket.close();
      await realtime.destroy();
      await app.close();
    }
  });
});
