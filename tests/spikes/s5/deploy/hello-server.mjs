import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { WebSocket, WebSocketServer } from "ws";

const { Pool } = pg;

const DEFAULT_BODY_LIMIT_BYTES = 262_144;
const DEFAULT_SYNC_STEP2_LIMIT_BYTES = 5_242_880;
const PROBE_STATUSES = new Set([200, 201, 202, 204, 400, 401, 403, 404, 409, 503]);
const OBJECT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;
const MAX_OBJECT_TEXT_LENGTH = 2000;

export function parseEnv(env = process.env) {
  const allowedOrigins = (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/u, ""))
    .filter(Boolean);
  return {
    port: Number.parseInt(env.PORT ?? "8080", 10),
    databaseUrl: env.DATABASE_URL ?? "",
    allowedOrigins,
    evalMode: env.EVAL_MODE === "true",
    wsToken: env.S5_WS_TOKEN ?? "",
    bodyLimitBytes: Number.parseInt(env.BODY_LIMIT_BYTES ?? String(DEFAULT_BODY_LIMIT_BYTES), 10),
    syncStep2LimitBytes: Number.parseInt(
      env.YJS_SYNC_STEP2_LIMIT_BYTES ?? String(DEFAULT_SYNC_STEP2_LIMIT_BYTES),
      10,
    ),
    processRole: env.PROCESS_ROLE ?? "all",
    flyRegion: env.FLY_REGION ?? null,
    publicWebUrl: env.PUBLIC_WEB_URL ?? null,
  };
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function tokenMatches(presented, expected) {
  if (typeof presented !== "string" || !expected) return false;
  const presentedBytes = Buffer.from(presented, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  if (presentedBytes.length !== expectedBytes.length) return false;
  return timingSafeEqual(presentedBytes, expectedBytes);
}

function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    request.on("data", (chunk) => {
      if (tooLarge) return;
      total += chunk.length;
      if (total > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      resolve(tooLarge ? { tooLarge: true, bytes: total } : { tooLarge: false, buffer: Buffer.concat(chunks) });
    });
    request.on("error", reject);
  });
}

export async function startHelloServer(options = {}) {
  const config = options.env ? parseEnv(options.env) : parseEnv(process.env);
  const host = options.host ?? "0.0.0.0";
  const port = options.port ?? config.port;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 20_000;
  const log = options.log ?? (() => {});

  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: 4,
    connectionTimeoutMillis: 5000,
  });
  // Keep idle client errors from crashing the process when Neon drops a connection.
  pool.on("error", () => {});

  const stats = {
    connections: 0,
    authenticated: 0,
    added: 0,
    broadcasts: 0,
    heartbeatSent: 0,
    messagesReceived: 0,
  };

  let schemaReady = false;
  let schemaPromise = null;
  async function ensureSchema() {
    if (schemaReady) return;
    if (!schemaPromise) {
      schemaPromise = pool
        .query(
          `CREATE TABLE IF NOT EXISTS s5_hello_objects (
             id text PRIMARY KEY,
             text text NOT NULL,
             created_at timestamptz NOT NULL DEFAULT now()
           )`,
        )
        .then(() => {
          schemaReady = true;
        })
        .finally(() => {
          schemaPromise = null;
        });
    }
    await schemaPromise;
  }

  function corsHeaders(origin) {
    return {
      "Access-Control-Allow-Origin": origin,
      Vary: "Origin",
      "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "Authorization,Content-Type,Idempotency-Key,X-Request-Id",
    };
  }

  function sendJson(response, status, body) {
    const baseHeaders = response._mirroHeaders ?? {};
    if (status === 204) {
      response.writeHead(204, baseHeaders);
      response.end();
      return;
    }
    const payload = JSON.stringify(body);
    response.writeHead(status, {
      ...baseHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(payload, "utf8"),
      "Cache-Control": "no-store",
    });
    response.end(payload);
  }

  async function handleRequest(request, response) {
    const requestIdHeader = request.headers["x-request-id"];
    const requestId =
      typeof requestIdHeader === "string" && requestIdHeader.length > 0 && requestIdHeader.length <= 128
        ? requestIdHeader
        : randomUUID();
    response.setHeader("X-Request-Id", requestId);
    response._mirroHeaders = { "X-Request-Id": requestId };

    let requestUrl;
    try {
      requestUrl = new URL(request.url ?? "/", "http://localhost");
    } catch {
      sendJson(response, 400, { error: "invalid_url" });
      return;
    }
    const origin = request.headers.origin;
    if (origin !== undefined) {
      if (!config.allowedOrigins.includes(origin)) {
        sendJson(response, 403, { error: "forbidden_origin" });
        return;
      }
      response._mirroHeaders = { ...response._mirroHeaders, ...corsHeaders(origin) };
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204, response._mirroHeaders);
      response.end();
      return;
    }

    try {
      if (requestUrl.pathname === "/healthz") {
        sendJson(response, 200, { ok: true });
        return;
      }

      if (requestUrl.pathname === "/readyz") {
        const started = performance.now();
        try {
          await pool.query("SELECT 1");
          await ensureSchema();
          sendJson(response, 200, {
            ok: true,
            db: "ok",
            db_ms: Math.round((performance.now() - started) * 100) / 100,
            role: config.processRole,
            region: config.flyRegion,
          });
        } catch {
          sendJson(response, 503, { ok: false, db: "error", error: "database_unavailable" });
        }
        return;
      }

      if (requestUrl.pathname === "/api/config") {
        if (request.method !== "GET") {
          sendJson(response, 405, { error: "method_not_allowed" });
          return;
        }
        sendJson(response, 200, { eval_mode: config.evalMode, ai_enabled: false });
        return;
      }

      if (requestUrl.pathname === "/api/eval/session") {
        if (request.method !== "POST") {
          sendJson(response, 405, { error: "method_not_allowed" });
          return;
        }
        if (!config.evalMode) {
          sendJson(response, 404, { error: "not_found" });
          return;
        }
        if (!config.wsToken) {
          sendJson(response, 503, { error: "eval_token_not_configured" });
          return;
        }
        sendJson(response, 201, {
          board_id: randomUUID(),
          owner_token: config.wsToken,
          editor_token: config.wsToken,
          commenter_token: config.wsToken,
          viewer_token: config.wsToken,
        });
        return;
      }

      if (requestUrl.pathname === "/api/probe") {
        const rawStatus = requestUrl.searchParams.get("status");
        const status = rawStatus === null ? 200 : Number.parseInt(rawStatus, 10);
        if (!PROBE_STATUSES.has(status)) {
          sendJson(response, 400, { error: "invalid_status" });
          return;
        }
        const body = await readBody(request, config.bodyLimitBytes);
        if (body.tooLarge) {
          sendJson(response, 413, {
            error: "payload_too_large",
            limit: config.bodyLimitBytes,
          });
          return;
        }
        const authorization = request.headers.authorization;
        const contentType = request.headers["content-type"] ?? null;
        let jsonValid = false;
        if (body.buffer.length > 0) {
          try {
            JSON.parse(body.buffer.toString("utf8"));
            jsonValid = true;
          } catch {
            jsonValid = false;
          }
        }
        sendJson(response, status, {
          status,
          method: request.method,
          request_id: requestId,
          authorization_present: Boolean(authorization),
          authorization_sha256: authorization ? sha256Hex(authorization) : null,
          content_type: contentType,
          body_bytes: body.buffer.length,
          body_sha256: sha256Hex(body.buffer),
          json_valid: jsonValid,
        });
        return;
      }

      sendJson(response, 404, { error: "not_found" });
    } catch {
      if (!response.headersSent) {
        sendJson(response, 500, { error: "internal_error" });
      } else {
        response.destroy();
      }
    }
  }

  const server = createServer((request, response) => {
    void handleRequest(request, response);
  });
  server.requestTimeout = 30_000;

  const maxPayload = Math.max(8 * 1024 * 1024, config.syncStep2LimitBytes + 1024 * 1024);
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: true,
    maxPayload,
  });

  async function sendSync(ws) {
    await ensureSchema();
    const result = await pool.query(
      "SELECT id, text FROM s5_hello_objects ORDER BY created_at ASC, id ASC",
    );
    const objects = result.rows.map((row) => ({ id: row.id, text: row.text }));
    ws.send(JSON.stringify({ type: "sync", objects }));
  }

  async function broadcastObject(object) {
    const payload = JSON.stringify({ type: "object", object });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN && client.authenticated === true) {
        client.send(payload);
      }
    }
    stats.broadcasts += 1;
  }

  async function handleAdd(ws, message) {
    const { id, text } = message;
    if (
      typeof id !== "string" ||
      !OBJECT_ID_PATTERN.test(id) ||
      typeof text !== "string" ||
      text.length > MAX_OBJECT_TEXT_LENGTH
    ) {
      ws.send(JSON.stringify({ type: "error", error: "invalid_object" }));
      return;
    }
    await ensureSchema();
    const inserted = await pool.query(
      `INSERT INTO s5_hello_objects (id, text) VALUES ($1, $2)
       ON CONFLICT (id) DO NOTHING
       RETURNING id, text`,
      [id, text],
    );
    let stored = inserted.rows[0];
    if (stored) {
      stats.added += 1;
    } else {
      const existing = await pool.query(
        "SELECT id, text FROM s5_hello_objects WHERE id = $1",
        [id],
      );
      stored = existing.rows[0];
    }
    if (inserted.rowCount === 1 && stored) {
      await broadcastObject({ id: stored.id, text: stored.text });
    }
    ws.send(JSON.stringify({ type: "saved", id }));
  }

  function handleAuthenticatedMessage(ws, message) {
    if (message.type === "add") {
      return handleAdd(ws, message);
    }
    if (message.type === "sync-step2") {
      if (typeof message.payload !== "string") {
        ws.send(JSON.stringify({ type: "error", error: "invalid_payload" }));
        return undefined;
      }
      const bytes = Buffer.byteLength(message.payload, "utf8");
      if (bytes > config.syncStep2LimitBytes) {
        ws.send(JSON.stringify({ type: "error", error: "payload_too_large" }));
        return undefined;
      }
      ws.send(JSON.stringify({ type: "sync-step2-ack", bytes }));
      return undefined;
    }
    ws.send(JSON.stringify({ type: "error", error: "unknown_message" }));
    return undefined;
  }

  function handleConnection(ws) {
    stats.connections += 1;
    ws.isAlive = true;
    ws.authenticated = false;
    const authTimer = setTimeout(() => {
      if (ws.authenticated !== true && ws.readyState === WebSocket.OPEN) {
        ws.close(4401, "unauthorized");
      }
    }, 5000);
    authTimer.unref?.();

    ws.on("pong", () => {
      ws.isAlive = true;
    });
    ws.on("error", () => {});
    ws.on("close", () => {
      clearTimeout(authTimer);
    });
    ws.on("message", (data) => {
      stats.messagesReceived += 1;
      let message;
      try {
        message = JSON.parse(data.toString("utf8"));
      } catch {
        ws.send(JSON.stringify({ type: "error", error: "invalid_json" }));
        return;
      }
      if (!message || typeof message !== "object" || Array.isArray(message)) {
        ws.send(JSON.stringify({ type: "error", error: "invalid_message" }));
        return;
      }
      if (ws.authenticated !== true) {
        if (message.type !== "auth" || !tokenMatches(message.token, config.wsToken)) {
          ws.close(4401, "unauthorized");
          return;
        }
        ws.authenticated = true;
        stats.authenticated += 1;
        clearTimeout(authTimer);
        void sendSync(ws).catch(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "error", error: "database_unavailable" }));
          }
        });
        return;
      }
      void Promise.resolve(handleAuthenticatedMessage(ws, message)).catch(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "error", error: "database_unavailable" }));
        }
      });
    });
  }

  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => {});
    let requestUrl;
    try {
      requestUrl = new URL(request.url ?? "/", "http://localhost");
    } catch {
      socket.destroy();
      return;
    }
    if (requestUrl.pathname !== "/realtime") {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    const origin = request.headers.origin;
    if (!origin || !config.allowedOrigins.includes(origin)) {
      const body = JSON.stringify({ error: "forbidden_origin" });
      socket.write(
        `HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`,
      );
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  });
  wss.on("connection", handleConnection);

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (ws.isAlive !== true) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
        stats.heartbeatSent += 1;
      } catch {
        ws.terminate();
      }
    }
  }, heartbeatIntervalMs);
  heartbeat.unref?.();

  await ensureSchema().catch(() => {
    // /readyz reports 503 until PostgreSQL is reachable; later requests retry.
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const url = `http://${displayHost}:${actualPort}`;
  const wsUrl = `ws://${displayHost}:${actualPort}`;

  log(
    JSON.stringify({
      event: "hello_server_listening",
      port: actualPort,
      role: config.processRole,
      region: config.flyRegion,
      evalMode: config.evalMode,
    }),
  );

  let closed = false;
  return {
    server,
    wss,
    pool,
    config,
    url,
    wsUrl,
    port: actualPort,
    stats,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      for (const client of wss.clients) {
        client.terminate();
      }
      wss.close();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
      await pool.end().catch(() => {});
    },
  };
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isDirectRun()) {
  const server = await startHelloServer({ env: process.env, log: (line) => console.log(line) });
  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());
}
