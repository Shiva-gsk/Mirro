import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

const BASE_ENV = {
  DATABASE_URL: "postgres://mirro:mirro@localhost:5432/mirro",
  DATABASE_URL_WORKER: "postgres://mirro_ai:mirro@localhost:5432/mirro",
};

describe("loadConfig", () => {
  it("applies documented defaults for every backend environment variable", () => {
    const config = loadConfig(BASE_ENV);

    expect(config.nodeEnv).toBe("development");
    expect(config.port).toBe(8080);
    expect(config.databaseUrl).toBe(BASE_ENV.DATABASE_URL);
    expect(config.databaseDirectUrl).toBeUndefined();
    expect(config.allowedOrigins).toEqual([]);
    expect(config.publicWebUrl).toBeUndefined();
    expect(config.evalMode).toBe(false);
    expect(config.sessionTtlHours).toBe(168);
    expect(config.bodyLimitBytes).toBe(262_144);
    expect(config.yjsUpdateLimitBytes).toBe(1_048_576);
    expect(config.yjsSyncStep2LimitBytes).toBe(5_242_880);
    expect(config.maxObjectsPerBoard).toBe(10_000);
    expect(config.wsFlushIntervalMs).toBe(100);
    expect(config.compactEveryUpdates).toBe(200);
    expect(config.compactIdleMs).toBe(30_000);
    expect(config.aiBaseUrl).toBe("https://openrouter.ai/api/v1");
    expect(config.aiApiKey).toBeUndefined();
    expect(config.aiModel).toBeUndefined();
    expect(config.aiFallbackModels).toEqual([]);
    expect(config.aiMaxTokens).toBe(2_000);
    expect(config.aiJobsPerMinPerUser).toBe(10);
    expect(config.aiJobsPerBoardConcurrent).toBe(3);
    expect(config.logLevel).toBe("info");
    expect(config.redisUrl).toBeUndefined();
    expect(config.processRole).toBe("all");
    expect(config.databaseUrlWorker).toBe(BASE_ENV.DATABASE_URL_WORKER);
    expect(config.workerConcurrency).toBe(2);
    expect(config.aiJobTimeoutMs).toBe(90_000);
    expect(config.snapshotKeep).toBe(3);
    expect(config.updateTailKeep).toBe(1_000);
    expect(config.versionAutoKeep).toBe(50);
    expect(config.boardStorageWarnBytes).toBe(26_214_400);
    expect(config.wsMaxMsgPerSec).toBe(100);
  });

  it("parses overrides for numbers, booleans, lists and optional values", () => {
    const config = loadConfig({
      ...BASE_ENV,
      NODE_ENV: "production",
      PORT: "9090",
      DATABASE_DIRECT_URL: "postgres://direct:direct@db.example.com:5432/mirro",
      ALLOWED_ORIGINS: "https://app.example.com, https://preview.example.com",
      PUBLIC_WEB_URL: "https://app.example.com",
      EVAL_MODE: "true",
      SESSION_TTL_HOURS: "24",
      BODY_LIMIT_BYTES: "1024",
      YJS_UPDATE_LIMIT_BYTES: "2048",
      YJS_SYNC_STEP2_LIMIT_BYTES: "4096",
      MAX_OBJECTS_PER_BOARD: "500",
      WS_FLUSH_INTERVAL_MS: "25",
      COMPACT_EVERY_UPDATES: "10",
      COMPACT_IDLE_MS: "5000",
      AI_BASE_URL: "https://llm.example.com/v1",
      AI_API_KEY: "test-key",
      AI_MODEL: "test/model",
      AI_FALLBACK_MODELS: "model/a, model/b",
      AI_MAX_TOKENS: "500",
      AI_JOBS_PER_MIN_PER_USER: "4",
      AI_JOBS_PER_BOARD_CONCURRENT: "2",
      LOG_LEVEL: "debug",
      REDIS_URL: "redis://localhost:6379",
      PROCESS_ROLE: "api",
      DATABASE_URL_WORKER: "",
      WORKER_CONCURRENCY: "4",
      AI_JOB_TIMEOUT_MS: "30000",
      SNAPSHOT_KEEP: "5",
      UPDATE_TAIL_KEEP: "50",
      VERSION_AUTO_KEEP: "10",
      BOARD_STORAGE_WARN_BYTES: "1048576",
      WS_MAX_MSG_PER_SEC: "40",
    });

    expect(config.nodeEnv).toBe("production");
    expect(config.port).toBe(9090);
    expect(config.databaseDirectUrl).toBe("postgres://direct:direct@db.example.com:5432/mirro");
    expect(config.allowedOrigins).toEqual([
      "https://app.example.com",
      "https://preview.example.com",
    ]);
    expect(config.publicWebUrl).toBe("https://app.example.com");
    expect(config.evalMode).toBe(true);
    expect(config.sessionTtlHours).toBe(24);
    expect(config.bodyLimitBytes).toBe(1024);
    expect(config.yjsUpdateLimitBytes).toBe(2048);
    expect(config.yjsSyncStep2LimitBytes).toBe(4096);
    expect(config.maxObjectsPerBoard).toBe(500);
    expect(config.wsFlushIntervalMs).toBe(25);
    expect(config.compactEveryUpdates).toBe(10);
    expect(config.compactIdleMs).toBe(5000);
    expect(config.aiBaseUrl).toBe("https://llm.example.com/v1");
    expect(config.aiApiKey).toBe("test-key");
    expect(config.aiModel).toBe("test/model");
    expect(config.aiFallbackModels).toEqual(["model/a", "model/b"]);
    expect(config.aiMaxTokens).toBe(500);
    expect(config.aiJobsPerMinPerUser).toBe(4);
    expect(config.aiJobsPerBoardConcurrent).toBe(2);
    expect(config.logLevel).toBe("debug");
    expect(config.redisUrl).toBe("redis://localhost:6379");
    expect(config.processRole).toBe("api");
    expect(config.databaseUrlWorker).toBeUndefined();
    expect(config.workerConcurrency).toBe(4);
    expect(config.aiJobTimeoutMs).toBe(30000);
    expect(config.snapshotKeep).toBe(5);
    expect(config.updateTailKeep).toBe(50);
    expect(config.versionAutoKeep).toBe(10);
    expect(config.boardStorageWarnBytes).toBe(1048576);
    expect(config.wsMaxMsgPerSec).toBe(40);
  });

  it("requires DATABASE_URL", () => {
    expect(() => loadConfig({ ...BASE_ENV, DATABASE_URL: "" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...BASE_ENV, DATABASE_URL: "" })).toThrow(/DATABASE_URL/);
  });

  it("requires DATABASE_URL_WORKER for worker and all roles only", () => {
    expect(() => loadConfig({ DATABASE_URL: BASE_ENV.DATABASE_URL, PROCESS_ROLE: "all" })).toThrow(
      /DATABASE_URL_WORKER/,
    );
    expect(() =>
      loadConfig({ DATABASE_URL: BASE_ENV.DATABASE_URL, PROCESS_ROLE: "worker" }),
    ).toThrow(/DATABASE_URL_WORKER/);
    expect(() =>
      loadConfig({ DATABASE_URL: BASE_ENV.DATABASE_URL, PROCESS_ROLE: "api" }),
    ).not.toThrow();
  });

  it("rejects malformed values with field paths and without echoing secret values", () => {
    const badNumber = () => loadConfig({ ...BASE_ENV, PORT: "not-a-port" });
    expect(badNumber).toThrow(ConfigError);
    expect(badNumber).toThrow(/PORT/);
    expect(badNumber).not.toThrow(/not-a-port/);

    expect(() => loadConfig({ ...BASE_ENV, PORT: "0" })).toThrow(/PORT/);
    expect(() => loadConfig({ ...BASE_ENV, PORT: "70000" })).toThrow(/PORT/);
    expect(() => loadConfig({ ...BASE_ENV, EVAL_MODE: "sometimes" })).toThrow(/EVAL_MODE/);
    expect(() => loadConfig({ ...BASE_ENV, PROCESS_ROLE: "everything" })).toThrow(/PROCESS_ROLE/);
    expect(() => loadConfig({ ...BASE_ENV, LOG_LEVEL: "loud" })).toThrow(/LOG_LEVEL/);
    expect(() => loadConfig({ ...BASE_ENV, NODE_ENV: "staging" })).toThrow(/NODE_ENV/);
    expect(() => loadConfig({ ...BASE_ENV, AI_BASE_URL: "not a url" })).toThrow(/AI_BASE_URL/);
    expect(() => loadConfig({ ...BASE_ENV, REDIS_URL: "http://not-redis" })).toThrow(/REDIS_URL/);
    expect(() =>
      loadConfig({ ...BASE_ENV, ALLOWED_ORIGINS: "https://app.example.com/path" }),
    ).toThrow(/ALLOWED_ORIGINS/);
    expect(() => loadConfig({ ...BASE_ENV, ALLOWED_ORIGINS: "ftp://app.example.com" })).toThrow(
      /ALLOWED_ORIGINS/,
    );

    const secret = "super-secret-value-123";
    const invalidUrl = () => loadConfig({ ...BASE_ENV, DATABASE_URL: `postgres://user:${secret}@` });
    expect(invalidUrl).toThrow(ConfigError);
    expect(invalidUrl).toThrow(/DATABASE_URL/);
    try {
      invalidUrl();
    } catch (error) {
      expect(String(error)).not.toContain(secret);
      expect(JSON.stringify(error)).not.toContain(secret);
    }

    const invalidLevel = () => loadConfig({ ...BASE_ENV, LOG_LEVEL: secret });
    try {
      invalidLevel();
    } catch (error) {
      expect(String(error)).not.toContain(secret);
    }
  });

  it("accepts only postgres URLs for database settings", () => {
    expect(() =>
      loadConfig({ ...BASE_ENV, DATABASE_URL: "https://example.com/db" }),
    ).toThrow(/DATABASE_URL/);
    expect(() =>
      loadConfig({ ...BASE_ENV, DATABASE_URL_WORKER: "mysql://example.com/db" }),
    ).toThrow(/DATABASE_URL_WORKER/);
    expect(() =>
      loadConfig({ ...BASE_ENV, DATABASE_DIRECT_URL: "https://example.com/db" }),
    ).toThrow(/DATABASE_DIRECT_URL/);
  });
});
