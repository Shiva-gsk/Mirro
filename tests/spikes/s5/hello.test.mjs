import { createHash, randomBytes } from "node:crypto";
import { deepStrictEqual, ok, strictEqual } from "node:assert/strict";
import test, { after, before } from "node:test";
import pg from "pg";
import WebSocket from "ws";
import { createTestDatabase } from "../../migrations/helpers.mjs";
import { parseEnv, startHelloServer } from "./deploy/hello-server.mjs";

const { Pool } = pg;
const ALLOWED_ORIGIN = "https://mirro.vercel.app";
const WS_TOKEN = "s5-test-ws-token-0123456789";

let database;
let pool;

before(async () => {
  database = await createTestDatabase();
  pool = new Pool({ connectionString: database.url });
});

after(async () => {
  await pool?.end();
  await database?.drop();
});

function baseEnv(overrides = {}) {
  return {
    DATABASE_URL: database.url,
    ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    EVAL_MODE: "true",
    S5_WS_TOKEN: WS_TOKEN,
    PUBLIC_WEB_URL: ALLOWED_ORIGIN,
    NODE_ENV: "test",
    ...overrides,
  };
}

async function start(overrides = {}, options = {}) {
  return startHelloServer({
    env: baseEnv(overrides),
    host: "127.0.0.1",
    port: 0,
    ...options,
  });
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function connectWs(url, options = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, {
      origin: options.origin ?? ALLOWED_ORIGIN,
      perMessageDeflate: options.perMessageDeflate ?? false,
    });
    const messages = [];
    let pingCount = 0;
    const waiters = [];
    ws.on("message", (data) => {
      const parsed = JSON.parse(data.toString("utf8"));
      messages.push(parsed);
      for (const waiter of [...waiters]) {
        if (waiter.predicate(parsed)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          clearTimeout(waiter.timer);
          waiter.resolve(parsed);
        }
      }
    });
    ws.on("ping", () => {
      pingCount += 1;
    });
    ws.waitFor = (predicate, timeout = 5000) =>
      new Promise((resolveWait, rejectWait) => {
        const existing = messages.find(predicate);
        if (existing) {
          resolveWait(existing);
          return;
        }
        const waiter = {
          predicate,
          resolve: resolveWait,
          timer: setTimeout(() => {
            waiters.splice(waiters.indexOf(waiter), 1);
            rejectWait(new Error("Timed out waiting for WebSocket message"));
          }, timeout),
        };
        waiters.push(waiter);
      });
    ws.messages = messages;
    ws.pingCount = () => pingCount;
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

function waitClose(ws, timeout = 5000) {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.CLOSED) {
      resolve({ code: 0, reason: "" });
      return;
    }
    const timer = setTimeout(() => reject(new Error("Timed out waiting for WebSocket close")), timeout);
    ws.once("close", (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString() });
    });
  });
}

function waitRejectedUpgrade(url, origin) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { origin });
    const timer = setTimeout(() => reject(new Error("Timed out waiting for rejected upgrade")), 5000);
    ws.once("unexpected-response", (_request, response) => {
      clearTimeout(timer);
      resolve(response.statusCode);
      ws.terminate();
    });
    ws.once("open", () => {
      clearTimeout(timer);
      ws.close();
      reject(new Error("Expected WebSocket upgrade to be rejected"));
    });
    ws.once("error", () => {
      // Error follows unexpected-response; ignored.
    });
  });
}

async function authenticate(ws) {
  ws.send(JSON.stringify({ type: "auth", token: WS_TOKEN }));
  return ws.waitFor((message) => message.type === "sync");
}

test("parseEnv parses allowlist, eval flag and numeric limits", () => {
  const parsed = parseEnv(
    baseEnv({
      ALLOWED_ORIGINS: "https://a.example, https://b.example/ ,,",
      EVAL_MODE: "false",
      BODY_LIMIT_BYTES: "1024",
      YJS_SYNC_STEP2_LIMIT_BYTES: "4194304",
      PROCESS_ROLE: "api",
    }),
  );
  deepStrictEqual(parsed.allowedOrigins, ["https://a.example", "https://b.example"]);
  strictEqual(parsed.evalMode, false);
  strictEqual(parsed.bodyLimitBytes, 1024);
  strictEqual(parsed.syncStep2LimitBytes, 4194304);
  strictEqual(parsed.processRole, "api");
});

test("health, readyz, config and eval gate work against real PostgreSQL", async () => {
  const off = await start({ EVAL_MODE: "false" });
  try {
    const health = await fetch(`${off.url}/healthz`);
    strictEqual(health.status, 200);
    deepStrictEqual(await health.json(), { ok: true });

    const ready = await fetch(`${off.url}/readyz`);
    strictEqual(ready.status, 200);
    const readyBody = await ready.json();
    strictEqual(readyBody.ok, true);
    strictEqual(readyBody.db, "ok");
    ok(typeof readyBody.db_ms === "number");

    const config = await fetch(`${off.url}/api/config`);
    strictEqual(config.status, 200);
    deepStrictEqual(await config.json(), { eval_mode: false, ai_enabled: false });

    const evalSession = await fetch(`${off.url}/api/eval/session`, { method: "POST" });
    strictEqual(evalSession.status, 404);
  } finally {
    await off.close();
  }

  const on = await start({ EVAL_MODE: "true" });
  try {
    const config = await fetch(`${on.url}/api/config`);
    deepStrictEqual(await config.json(), { eval_mode: true, ai_enabled: false });
    const evalSession = await fetch(`${on.url}/api/eval/session`, { method: "POST" });
    strictEqual(evalSession.status, 201);
    const body = await evalSession.json();
    deepStrictEqual(Object.keys(body).sort(), [
      "board_id",
      "commenter_token",
      "editor_token",
      "owner_token",
      "viewer_token",
    ]);
    strictEqual(body.owner_token, WS_TOKEN);
    ok(/^[0-9a-f-]{36}$/u.test(body.board_id));
  } finally {
    await on.close();
  }

  const broken = await start({ DATABASE_URL: "postgres://mirro:mirro@127.0.0.1:1/nope" });
  try {
    const ready = await fetch(`${broken.url}/readyz`);
    strictEqual(ready.status, 503);
    const body = await ready.json();
    strictEqual(body.ok, false);
  } finally {
    await broken.close();
  }
});

test("probe passes statuses, auth header hash, request IDs, body limit and origin policy", async () => {
  const server = await start({ BODY_LIMIT_BYTES: "2048" });
  try {
    const statuses = [200, 201, 202, 204, 400, 401, 403, 404, 409, 503];
    for (const status of statuses) {
      const body = status === 204 ? undefined : JSON.stringify({ hello: status });
      const response = await fetch(`${server.url}/api/probe?status=${status}`, {
        method: "POST",
        headers: {
          Authorization: "Bearer probe-token",
          "Content-Type": "application/json",
          "X-Request-Id": `req-${status}`,
        },
        body,
      });
      strictEqual(response.status, status);
      strictEqual(response.headers.get("x-request-id"), `req-${status}`);
      if (status === 204) {
        strictEqual(await response.text(), "");
      } else {
        const echoed = await response.json();
        strictEqual(echoed.status, status);
        strictEqual(echoed.request_id, `req-${status}`);
        strictEqual(echoed.authorization_present, true);
        strictEqual(echoed.authorization_sha256, sha256Hex("Bearer probe-token"));
        ok(!JSON.stringify(echoed).includes("probe-token"));
      }
    }

    const generatedId = await fetch(`${server.url}/api/probe`);
    ok((await generatedId.json()).request_id.length >= 8);

    const atLimit = "a".repeat(2048);
    const accepted = await fetch(`${server.url}/api/probe`, {
      method: "POST",
      body: atLimit,
    });
    strictEqual(accepted.status, 200);
    const acceptedBody = await accepted.json();
    strictEqual(acceptedBody.body_bytes, 2048);
    strictEqual(acceptedBody.body_sha256, sha256Hex(atLimit));

    const overLimit = await fetch(`${server.url}/api/probe`, {
      method: "POST",
      body: "a".repeat(2049),
    });
    strictEqual(overLimit.status, 413);

    const allowed = await fetch(`${server.url}/api/config`, {
      headers: { Origin: ALLOWED_ORIGIN },
    });
    strictEqual(allowed.status, 200);
    strictEqual(allowed.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);

    const denied = await fetch(`${server.url}/api/config`, {
      headers: { Origin: "https://evil.example" },
    });
    strictEqual(denied.status, 403);
    deepStrictEqual(await denied.json(), { error: "forbidden_origin" });

    const unknown = await fetch(`${server.url}/api/nope`);
    strictEqual(unknown.status, 404);
  } finally {
    await server.close();
  }
});

test("WebSocket rejects bad origins/paths and unauthorized sockets", async () => {
  const server = await start();
  try {
    strictEqual(
      await waitRejectedUpgrade(`${server.wsUrl}/realtime`, "https://evil.example"),
      403,
    );
    strictEqual(await waitRejectedUpgrade(`${server.wsUrl}/other`, ALLOWED_ORIGIN), 404);

    const ws = await connectWs(`${server.wsUrl}/realtime`);
    ws.send(JSON.stringify({ type: "auth", token: "wrong-token" }));
    const closed = await waitClose(ws);
    strictEqual(closed.code, 4401);
  } finally {
    await server.close();
  }
});

test("two clients sync through PostgreSQL, duplicate adds are idempotent, saved follows commit", async () => {
  const server = await start();
  try {
    const a = await connectWs(`${server.wsUrl}/realtime`);
    await authenticate(a);
    const b = await connectWs(`${server.wsUrl}/realtime`);
    const initialB = await authenticate(b);
    strictEqual(initialB.objects.length, 0);

    a.send(JSON.stringify({ type: "add", id: "obj-1", text: "Hello from A" }));
    const savedA = await a.waitFor((message) => message.type === "saved" && message.id === "obj-1");
    strictEqual(savedA.id, "obj-1");
    const row = await pool.query("SELECT text FROM s5_hello_objects WHERE id = $1", ["obj-1"]);
    strictEqual(row.rows[0].text, "Hello from A");
    const broadcastB = await b.waitFor(
      (message) => message.type === "object" && message.object.id === "obj-1",
    );
    strictEqual(broadcastB.object.text, "Hello from A");

    const acceptedBefore = server.stats.added;
    b.send(JSON.stringify({ type: "add", id: "obj-1", text: "Duplicate" }));
    await b.waitFor((message) => message.type === "saved" && message.id === "obj-1");
    strictEqual(server.stats.added, acceptedBefore);
    const rows = await pool.query("SELECT count(*)::int AS count FROM s5_hello_objects WHERE id = $1", [
      "obj-1",
    ]);
    strictEqual(rows.rows[0].count, 1);
    const rowAfter = await pool.query("SELECT text FROM s5_hello_objects WHERE id = $1", ["obj-1"]);
    strictEqual(rowAfter.rows[0].text, "Hello from A");

    const c = await connectWs(`${server.wsUrl}/realtime`);
    const syncedC = await authenticate(c);
    deepStrictEqual(syncedC.objects, [{ id: "obj-1", text: "Hello from A" }]);

    a.close();
    b.close();
    c.close();
  } finally {
    await server.close();
  }
});

test("state survives a server restart and large frames, compression and heartbeat work", async () => {
  const first = await start();
  let second;
  try {
    await pool.query("DELETE FROM s5_hello_objects");
    const ws = await connectWs(`${first.wsUrl}/realtime`);
    await authenticate(ws);
    ws.send(JSON.stringify({ type: "add", id: "persisted-1", text: "survive" }));
    await ws.waitFor((message) => message.type === "saved" && message.id === "persisted-1");
    ws.close();
  } finally {
    await first.close();
  }

  second = await start({}, { heartbeatIntervalMs: 300 });
  try {
    const ws = await connectWs(`${second.wsUrl}/realtime`, { perMessageDeflate: true });
    const sync = await authenticate(ws);
    ok(
      ws.extensions.includes("permessage-deflate"),
      `expected permessage-deflate, got ${ws.extensions}`,
    );
    deepStrictEqual(sync.objects, [{ id: "persisted-1", text: "survive" }]);

    const payload = randomBytes(3 * 1024 * 1024).toString("base64");
    const bytes = Buffer.byteLength(payload, "utf8");
    ok(bytes >= 4 * 1024 * 1024, `expected >= 4 MB payload, got ${bytes}`);
    ws.send(JSON.stringify({ type: "sync-step2", payload }));
    const ack = await ws.waitFor((message) => message.type === "sync-step2-ack", 15000);
    strictEqual(ack.bytes, bytes);
    strictEqual(ws.readyState, WebSocket.OPEN);

    const deadline = Date.now() + 5000;
    while (ws.pingCount() < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    ok(ws.pingCount() >= 2, `expected heartbeat pings, got ${ws.pingCount()}`);
    ok(second.stats.heartbeatSent >= 2);
    strictEqual(ws.readyState, WebSocket.OPEN);
    ws.close();
  } finally {
    await second?.close();
  }
});
