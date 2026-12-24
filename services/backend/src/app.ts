import { randomUUID } from "node:crypto";
import cors from "@fastify/cors";
import Fastify, {
  LogController,
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from "fastify";
import type { Pool } from "pg";
import { HttpError } from "./api/errors.js";
import { registerBoardObjectRoutes } from "./api/board-objects-routes.js";
import { registerCommentRoutes } from "./api/comment-routes.js";
import { registerEvalRoutes } from "./api/eval-routes.js";
import { registerVersionRoutes } from "./api/version-routes.js";
import { registerWorkspaceRoutes } from "./api/workspace-routes.js";
import { registerAiRoutes } from "./ai/routes.js";
import { registerAuthRoutes } from "./auth/routes.js";
import type { BackendConfig } from "./config.js";
import { createMutationGateway } from "./gateway/mutation-gateway.js";
import { checkMigrations } from "./migrations.js";
import type { RealtimeServer } from "./realtime/server.js";

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;

export interface BuildAppOptions {
  config: BackendConfig;
  pool: Pool;
  logger?: FastifyBaseLogger;
  realtime?: RealtimeServer;
}

interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    request_id: string;
  };
}

function errorEnvelope(code: string, message: string, requestId: string): ErrorEnvelope {
  return { error: { code, message, request_id: requestId } };
}

function pathnameOf(url: string): string {
  const queryIndex = url.indexOf("?");
  return queryIndex === -1 ? url : url.slice(0, queryIndex);
}

function requestIdFromHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string" && SAFE_REQUEST_ID.test(value)) {
    return value;
  }
  if (Array.isArray(value) && value.length === 1) {
    const single = value[0];
    if (single !== undefined && SAFE_REQUEST_ID.test(single)) {
      return single;
    }
  }
  return undefined;
}

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const { config, pool } = options;
  const allowedOrigins = new Set(config.allowedOrigins);

  const serverOptions: FastifyServerOptions = {
    bodyLimit: config.bodyLimitBytes,
    logController: new LogController({ disableRequestLogging: true }),
    genReqId(request) {
      return requestIdFromHeader(request.headers["x-request-id"]) ?? randomUUID();
    },
    ...(options.logger
      ? { loggerInstance: options.logger }
      : {
          logger: {
            level: config.logLevel,
            redact: [
              "req.headers.authorization",
              "req.headers.cookie",
              "headers.authorization",
              "headers.cookie",
            ],
          },
        }),
  };

  const app = Fastify(serverOptions);

  void app.register(cors, {
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    methods: ["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Authorization", "Content-Type", "Idempotency-Key", "X-Request-Id"],
    maxAge: 600,
  });

  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-request-id", request.id);
    const origin = request.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      return reply
        .code(403)
        .send(errorEnvelope("FORBIDDEN_ORIGIN", "Origin not allowed", request.id));
    }
    return undefined;
  });

  app.addHook("onResponse", async (request, reply) => {
    request.log.info(
      {
        request_id: request.id,
        method: request.method,
        path: pathnameOf(request.url),
        status_code: reply.statusCode,
        duration_ms: reply.elapsedTime,
      },
      "request completed",
    );
  });

  app.addHook("onClose", async () => {
    await pool.end();
  });

  app.setNotFoundHandler((request, reply) => {
    void reply.code(404).send(errorEnvelope("NOT_FOUND", "Route not found", request.id));
  });

  app.setErrorHandler((caught, request, reply) => {
    if (caught instanceof HttpError) {
      void reply
        .code(caught.statusCode)
        .send(errorEnvelope(caught.code, caught.message, request.id));
      return;
    }
    const error = caught as FastifyError;
    const statusCode = error.statusCode ?? 500;
    if (statusCode === 413) {
      void reply
        .code(413)
        .send(errorEnvelope("PAYLOAD_TOO_LARGE", "Payload too large", request.id));
      return;
    }
    if (statusCode >= 400 && statusCode < 500) {
      request.log.warn(
        {
          request_id: request.id,
          status_code: statusCode,
          error_code: error.code ?? "BAD_REQUEST",
        },
        "request rejected",
      );
      void reply.code(statusCode).send(errorEnvelope("BAD_REQUEST", "Bad request", request.id));
      return;
    }
    request.log.error(
      {
        request_id: request.id,
        status_code: 500,
        error_name: error.name,
      },
      "request failed",
    );
    void reply.code(500).send(errorEnvelope("INTERNAL_ERROR", "Internal server error", request.id));
  });

  app.get("/healthz", async () => ({ ok: true }));

  app.get("/readyz", async (request, reply) => {
    const startedAt = performance.now();
    let dbOk: boolean;
    try {
      await pool.query("SELECT 1");
      dbOk = true;
    } catch {
      dbOk = false;
    }
    const dbMs = Math.round((performance.now() - startedAt) * 1000) / 1000;

    if (!dbOk) {
      request.log.error({ request_id: request.id }, "readiness failed: database unreachable");
      return reply.code(503).send({
        ok: false,
        db: "error",
        migrations: "unknown",
        error: { code: "NOT_READY", message: "Service not ready", request_id: request.id },
      });
    }

    let migrationsStatus: "ok" | "missing" | "mismatched" | "unknown" = "unknown";
    try {
      const status = await checkMigrations({ connectionString: config.databaseUrl });
      if (status.ok) {
        migrationsStatus = "ok";
      } else if (status.mismatched.length > 0) {
        migrationsStatus = "mismatched";
      } else if (status.missing.length > 0) {
        migrationsStatus = "missing";
      }
    } catch {
      migrationsStatus = "unknown";
    }

    if (migrationsStatus !== "ok") {
      request.log.error(
        { request_id: request.id, migrations: migrationsStatus },
        "readiness failed: migrations not ready",
      );
      return reply.code(503).send({
        ok: false,
        db: "ok",
        migrations: migrationsStatus,
        error: { code: "NOT_READY", message: "Service not ready", request_id: request.id },
      });
    }

    return reply.code(200).send({ ok: true, db: "ok", db_ms: dbMs, migrations: "ok" });
  });

  app.get("/api/config", async () => ({
    eval_mode: config.evalMode,
    ai_enabled: Boolean(config.aiApiKey && config.aiModel),
  }));

  const gateway = createMutationGateway({
    pool,
    ...(options.realtime ? { realtime: options.realtime } : {}),
  });
  registerAuthRoutes(app, { pool, config });
  registerEvalRoutes(app, { pool, config });
  registerWorkspaceRoutes(app, {
    pool,
    config,
    ...(options.realtime ? { realtime: options.realtime } : {}),
  });
  registerBoardObjectRoutes(app, { pool, gateway });
  registerVersionRoutes(app, { pool, config, gateway });
  registerCommentRoutes(app, { pool });
  registerAiRoutes(app, { pool, config, gateway });

  return app;
}
