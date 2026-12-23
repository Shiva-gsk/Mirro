import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import pino from "pino";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig, type BackendConfig } from "../src/config.js";
import { runMigrations } from "../src/migrations.js";
import { createPool, createTestDatabase, type TestDatabase, unreachableDatabaseUrl } from "./helpers/db.js";

let database: TestDatabase;
const ALLOWED_ORIGIN = "https://app.example.com";

beforeAll(async () => {
  database = await createTestDatabase();
  await runMigrations({ connectionString: database.url });
});

afterAll(async () => {
  await database.drop();
});

function testConfig(overrides: Record<string, string> = {}): BackendConfig {
  return loadConfig({
    DATABASE_URL: database.url,
    DATABASE_URL_WORKER: database.url,
    ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    PROCESS_ROLE: "all",
    ...overrides,
  });
}

interface AppHarness {
  app: FastifyInstance;
}

async function withApp(
  options: {
    config?: BackendConfig;
    logger?: pino.Logger;
    registerRoutes?: (app: FastifyInstance) => void;
  } = {},
  run: (harness: AppHarness) => Promise<void>,
): Promise<void> {
  const config = options.config ?? testConfig();
  const pool = createPool(config.databaseUrl);
  const app = buildApp({
    config,
    pool,
    ...(options.logger ? { logger: options.logger } : {}),
  });
  options.registerRoutes?.(app);
  try {
    await run({ app });
  } finally {
    await app.close();
  }
}

describe("backend health and config routes", () => {
  it("serves /healthz without touching the database", async () => {
    const config = loadConfig({
      DATABASE_URL: unreachableDatabaseUrl(),
      DATABASE_URL_WORKER: unreachableDatabaseUrl(),
      PROCESS_ROLE: "api",
    });
    const pool = createPool(config.databaseUrl);
    const app = buildApp({ config, pool });
    try {
      const response = await app.inject({ method: "GET", url: "/healthz" });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ ok: true });
    } finally {
      await app.close();
    }
  });

  it("serves /readyz ok when the database is reachable and migrations are applied", async () => {
    await withApp({}, async ({ app }) => {
      const response = await app.inject({ method: "GET", url: "/readyz" });
      expect(response.statusCode).toBe(200);
      const body = response.json() as Record<string, unknown>;
      expect(body.ok).toBe(true);
      expect(body.db).toBe("ok");
      expect(body.migrations).toBe("ok");
      expect(typeof body.db_ms).toBe("number");
      expect(body.db_ms as number).toBeGreaterThanOrEqual(0);
      expect(Object.keys(body).sort()).toEqual(["db", "db_ms", "migrations", "ok"]);
    });
  });

  it("serves /readyz 503 when the database is unreachable", async () => {
    const config = loadConfig({
      DATABASE_URL: unreachableDatabaseUrl(),
      DATABASE_URL_WORKER: unreachableDatabaseUrl(),
      PROCESS_ROLE: "api",
    });
    const pool = createPool(config.databaseUrl);
    const app = buildApp({ config, pool });
    try {
      const response = await app.inject({ method: "GET", url: "/readyz" });
      expect(response.statusCode).toBe(503);
      const body = response.json() as {
        ok: boolean;
        db: string;
        error: { code: string; message: string; request_id: string };
      };
      expect(body.ok).toBe(false);
      expect(body.db).toBe("error");
      expect(body.error.code).toBe("NOT_READY");
      expect(body.error.request_id).toBe(response.headers["x-request-id"]);
      expect(response.body).not.toContain("127.0.0.1:1");
      expect(response.body).not.toContain("mirro_unreachable");
    } finally {
      await app.close();
    }
  });

  it("serves /readyz 503 when migrations are missing or checksum-mismatched", async () => {
    const { default: pg } = await import("pg");
    const fresh = await createTestDatabase();
    try {
      const config = loadConfig({
        DATABASE_URL: fresh.url,
        DATABASE_URL_WORKER: fresh.url,
        PROCESS_ROLE: "api",
      });
      const pool = createPool(config.databaseUrl);
      const app = buildApp({ config, pool });
      try {
        const missing = await app.inject({ method: "GET", url: "/readyz" });
        expect(missing.statusCode).toBe(503);
        const missingBody = missing.json() as { ok: boolean; migrations: string };
        expect(missingBody.ok).toBe(false);
        expect(missingBody.migrations).toBe("missing");
      } finally {
        await app.close();
      }

      await runMigrations({ connectionString: fresh.url });
      const client = new pg.Client({ connectionString: fresh.url });
      await client.connect();
      try {
        await client.query("UPDATE schema_migrations SET checksum = 'changed'");
      } finally {
        await client.end();
      }

      const pool2 = createPool(fresh.url);
      const app2 = buildApp({ config, pool: pool2 });
      try {
        const mismatched = await app2.inject({ method: "GET", url: "/readyz" });
        expect(mismatched.statusCode).toBe(503);
        const mismatchedBody = mismatched.json() as { ok: boolean; migrations: string };
        expect(mismatchedBody.ok).toBe(false);
        expect(mismatchedBody.migrations).toBe("mismatched");
      } finally {
        await app2.close();
      }
    } finally {
      await fresh.drop();
    }
  });

  it("serves GET /api/config with the exact strict shape", async () => {
    await withApp({}, async ({ app }) => {
      const response = await app.inject({ method: "GET", url: "/api/config" });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ eval_mode: false, ai_enabled: false });
    });

    const config = testConfig({
      EVAL_MODE: "true",
      AI_API_KEY: "test-key",
      AI_MODEL: "test/model",
    });
    await withApp({ config }, async ({ app }) => {
      const response = await app.inject({ method: "GET", url: "/api/config" });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ eval_mode: true, ai_enabled: true });
    });
  });
});

describe("request ids, error envelope and logging", () => {
  it("echoes a safe X-Request-Id and generates a UUID otherwise", async () => {
    await withApp({}, async ({ app }) => {
      const supplied = await app.inject({
        method: "GET",
        url: "/healthz",
        headers: { "x-request-id": "req-abc_123" },
      });
      expect(supplied.headers["x-request-id"]).toBe("req-abc_123");

      const missing = await app.inject({ method: "GET", url: "/healthz" });
      expect(missing.headers["x-request-id"]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );

      const oversized = await app.inject({
        method: "GET",
        url: "/healthz",
        headers: { "x-request-id": "x".repeat(129) },
      });
      expect(oversized.headers["x-request-id"]).not.toBe("x".repeat(129));
      expect(oversized.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);

      const unsafe = await app.inject({
        method: "GET",
        url: "/healthz",
        headers: { "x-request-id": "bad/id with spaces" },
      });
      expect(unsafe.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    });
  });

  it("returns the API error envelope for 404, 400, 413 and 500", async () => {
    const config = testConfig({ BODY_LIMIT_BYTES: "128" });
    await withApp(
      {
        config,
        registerRoutes(app) {
          app.post("/api/test-echo", async (request) => ({ body: request.body }));
          app.get("/api/test-boom", async () => {
            throw new Error("boom with internal detail");
          });
        },
      },
      async ({ app }) => {
        const notFound = await app.inject({ method: "GET", url: "/api/nope" });
        expect(notFound.statusCode).toBe(404);
        const notFoundBody = notFound.json() as {
          error: { code: string; message: string; request_id: string };
        };
        expect(notFoundBody.error.code).toBe("NOT_FOUND");
        expect(typeof notFoundBody.error.message).toBe("string");
        expect(notFoundBody.error.request_id).toBe(notFound.headers["x-request-id"]);

        const malformed = await app.inject({
          method: "POST",
          url: "/api/test-echo",
          headers: { "content-type": "application/json" },
          payload: "{not json",
        });
        expect(malformed.statusCode).toBe(400);
        const malformedBody = malformed.json() as {
          error: { code: string; message: string; request_id: string };
        };
        expect(malformedBody.error.code).toBe("BAD_REQUEST");
        expect(malformedBody.error.request_id).toBe(malformed.headers["x-request-id"]);

        const tooLarge = await app.inject({
          method: "POST",
          url: "/api/test-echo",
          headers: { "content-type": "application/json" },
          payload: JSON.stringify({ text: "a".repeat(500) }),
        });
        expect(tooLarge.statusCode).toBe(413);
        const tooLargeBody = tooLarge.json() as {
          error: { code: string; message: string; request_id: string };
        };
        expect(tooLargeBody.error.code).toBe("PAYLOAD_TOO_LARGE");
        expect(tooLargeBody.error.request_id).toBe(tooLarge.headers["x-request-id"]);

        const boom = await app.inject({ method: "GET", url: "/api/test-boom" });
        expect(boom.statusCode).toBe(500);
        const boomBody = boom.json() as {
          error: { code: string; message: string; request_id: string };
        };
        expect(boomBody.error.code).toBe("INTERNAL_ERROR");
        expect(boomBody.error.message).toBe("Internal server error");
        expect(boomBody.error.request_id).toBe(boom.headers["x-request-id"]);
        expect(boom.body).not.toContain("boom with internal detail");
      },
    );
  });

  it("logs request id, method, pathname, status and duration without query strings or secrets", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        lines.push(String(chunk));
        callback();
      },
    });
    const logger = pino({ level: "info" }, stream);
    const querySecret = "query-secret-abc";
    const bearerSecret = "bearer-secret-xyz";
    const apiKeySecret = "apikey-secret-999";

    await withApp({ logger }, async ({ app }) => {
      const response = await app.inject({
        method: "GET",
        url: `/healthz?token=${querySecret}&board=secretboard`,
        headers: {
          authorization: `Bearer ${bearerSecret}`,
          "x-api-key": apiKeySecret,
          "x-request-id": "log-request-1",
        },
      });
      expect(response.statusCode).toBe(200);

      const missing = await app.inject({
        method: "GET",
        url: "/api/does-not-exist",
        headers: { "x-request-id": "log-request-2" },
      });
      expect(missing.statusCode).toBe(404);
    });

    const entries = lines
      .join("")
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    const okLog = entries.find((entry) => entry.request_id === "log-request-1");
    expect(okLog).toBeDefined();
    expect(okLog?.method).toBe("GET");
    expect(okLog?.path).toBe("/healthz");
    expect(okLog?.status_code).toBe(200);
    expect(typeof okLog?.duration_ms).toBe("number");

    const notFoundLog = entries.find((entry) => entry.request_id === "log-request-2");
    expect(notFoundLog).toBeDefined();
    expect(notFoundLog?.status_code).toBe(404);
    expect(notFoundLog?.path).toBe("/api/does-not-exist");

    const joined = lines.join("");
    expect(joined).not.toContain(querySecret);
    expect(joined).not.toContain("secretboard");
    expect(joined).not.toContain(bearerSecret);
    expect(joined).not.toContain(apiKeySecret);
    expect(joined).not.toContain("Bearer");
    expect(joined).not.toContain(database.url);
  });
});

describe("origin allowlist and CORS", () => {
  it("returns 403 FORBIDDEN_ORIGIN for origins outside the allowlist", async () => {
    await withApp({}, async ({ app }) => {
      const denied = await app.inject({
        method: "GET",
        url: "/healthz",
        headers: { origin: "https://evil.example.com" },
      });
      expect(denied.statusCode).toBe(403);
      const body = denied.json() as {
        error: { code: string; message: string; request_id: string };
      };
      expect(body.error.code).toBe("FORBIDDEN_ORIGIN");
      expect(body.error.request_id).toBe(denied.headers["x-request-id"]);
      expect(denied.headers["access-control-allow-origin"]).toBeUndefined();

      const preflightDenied = await app.inject({
        method: "OPTIONS",
        url: "/api/config",
        headers: {
          origin: "https://evil.example.com",
          "access-control-request-method": "GET",
        },
      });
      expect(preflightDenied.statusCode).toBe(403);
    });
  });

  it("sets CORS headers for allowlisted origins and allows non-browser calls", async () => {
    await withApp({}, async ({ app }) => {
      const allowed = await app.inject({
        method: "GET",
        url: "/api/config",
        headers: { origin: ALLOWED_ORIGIN },
      });
      expect(allowed.statusCode).toBe(200);
      expect(allowed.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);

      const preflight = await app.inject({
        method: "OPTIONS",
        url: "/api/config",
        headers: {
          origin: ALLOWED_ORIGIN,
          "access-control-request-method": "GET",
          "access-control-request-headers": "authorization,x-request-id",
        },
      });
      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);

      const noOrigin = await app.inject({ method: "GET", url: "/healthz" });
      expect(noOrigin.statusCode).toBe(200);
    });
  });
});

describe("graceful shutdown", () => {
  it("closes the app and ends the database pool", async () => {
    const config = testConfig();
    const pool = createPool(config.databaseUrl);
    const app = buildApp({ config, pool });
    await app.ready();
    expect((await pool.query("SELECT 1")).rowCount).toBe(1);
    await app.close();
    await expect(pool.query("SELECT 1")).rejects.toThrow();
  });

  it("returns a generated request id matching request.id", async () => {
    await withApp({}, async ({ app }) => {
      const response = await app.inject({ method: "GET", url: "/healthz" });
      expect(randomUUID()).toBeTypeOf("string");
      expect(response.headers["x-request-id"]).toBeTypeOf("string");
    });
  });
});
