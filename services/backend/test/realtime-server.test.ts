import { HocuspocusProvider } from "@hocuspocus/provider";
import { createBoardClient } from "@mirro/crdt-client";
import { createHash } from "node:crypto";
import WebSocket from "ws";
import * as Y from "yjs";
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

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for condition");
}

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

  it("authenticates provider sockets, broadcasts updates live, and persists them", async () => {
    const config = loadConfig({
      DATABASE_URL: database.url,
      DATABASE_URL_WORKER: database.url,
      PROCESS_ROLE: "api",
      ALLOWED_ORIGINS: "http://127.0.0.1",
    });
    const testPool = createPool(database.url);
    const app = buildApp({ config, pool: testPool });
    const realtime = createRealtime({ pool: testPool, config });
    await app.listen({ port: 0, host: "127.0.0.1" });
    realtime.attach(app.server);

    const address = app.server.address();
    if (!address || typeof address === "string") {
      throw new Error("Realtime test server has no TCP address");
    }

    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const providerA = new HocuspocusProvider({
      url: `ws://127.0.0.1:${address.port}/realtime`,
      name: `board:${boardId}`,
      document: docA,
      token: editorToken,
    });
    const providerB = new HocuspocusProvider({
      url: `ws://127.0.0.1:${address.port}/realtime`,
      name: `board:${boardId}`,
      document: docB,
      token: editorToken,
    });

    try {
      await waitFor(
        () =>
          providerA.isAuthenticated &&
          providerB.isAuthenticated &&
          providerA.isSynced &&
          providerB.isSynced,
      );

      const objectId = "obj_realtimebroadcast";
      docA.transact(() => {
        const objectMap = new Y.Map<unknown>();
        objectMap.set("id", objectId);
        objectMap.set("type", "sticky");
        objectMap.set("x", 12);
        objectMap.set("y", 34);
        objectMap.set("w", 200);
        objectMap.set("h", 120);
        objectMap.set("z", 1);
        objectMap.set("text", "live update");
        docA.getMap("objects").set(objectId, objectMap);
      });

      await waitFor(() => {
        const received = docB.getMap("objects").get(objectId);
        return received instanceof Y.Map && received.get("text") === "live update";
      });

      let persisted = false;
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline) {
        const rows = await testPool.query(
          "SELECT update_id FROM board_updates WHERE board_id = $1",
          [boardId],
        );
        if (rows.rowCount !== null && rows.rowCount > 0) {
          persisted = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(persisted).toBe(true);
    } finally {
      providerA.destroy();
      providerB.destroy();
      docA.destroy();
      docB.destroy();
      await realtime.destroy();
      await app.close();
    }
  });

  it("reports Saved and clears unsynced count only after sync and commit acks", async () => {
    const config = loadConfig({
      DATABASE_URL: database.url,
      DATABASE_URL_WORKER: database.url,
      PROCESS_ROLE: "api",
      ALLOWED_ORIGINS: "http://127.0.0.1",
    });
    const testPool = createPool(database.url);
    const app = buildApp({ config, pool: testPool });
    const realtime = createRealtime({ pool: testPool, config });
    await app.listen({ port: 0, host: "127.0.0.1" });
    realtime.attach(app.server);

    const address = app.server.address();
    if (!address || typeof address === "string") {
      throw new Error("Realtime test server has no TCP address");
    }

    const client = createBoardClient({
      boardId,
      wsUrl: `ws://127.0.0.1:${address.port}/realtime`,
      token: editorToken,
    });

    try {
      await waitFor(
        () => client.getConnectionState() === "connected" && client.getSaveStatus() === "Saved",
      );
      expect(client.getUnsyncedCount()).toBe(0);

      const objectId = "obj_savestatuseditor";
      client.createObject({
        id: objectId,
        type: "sticky",
        x: 5,
        y: 6,
        w: 200,
        h: 120,
        z: 1,
        text: "acked",
      });
      await waitFor(() => client.getSaveStatus() === "Saved");
      expect(client.getUnsyncedCount()).toBe(0);

      const rows = await testPool.query(
        "SELECT update_id FROM board_updates WHERE board_id = $1",
        [boardId],
      );
      expect(rows.rowCount).toBeGreaterThan(0);
    } finally {
      client.destroy();
      await realtime.destroy();
      await app.close();
    }
  });

  it("reports Saved for a read-only viewer after sync without write acknowledgements", async () => {
    const config = loadConfig({
      DATABASE_URL: database.url,
      DATABASE_URL_WORKER: database.url,
      PROCESS_ROLE: "api",
      ALLOWED_ORIGINS: "http://127.0.0.1",
    });
    const testPool = createPool(database.url);
    const app = buildApp({ config, pool: testPool });
    const realtime = createRealtime({ pool: testPool, config });
    await app.listen({ port: 0, host: "127.0.0.1" });
    realtime.attach(app.server);

    const address = app.server.address();
    if (!address || typeof address === "string") {
      throw new Error("Realtime test server has no TCP address");
    }

    const client = createBoardClient({
      boardId,
      wsUrl: `ws://127.0.0.1:${address.port}/realtime`,
      token: viewerToken,
    });

    try {
      await waitFor(
        () => client.getConnectionState() === "connected" && client.getSaveStatus() === "Saved",
      );
    } finally {
      client.destroy();
      await realtime.destroy();
      await app.close();
    }
  });
});
