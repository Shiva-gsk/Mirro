import { z } from "zod";

export type ProcessRole = "api" | "worker" | "all";
export type LogLevel = "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";

export interface BackendConfig {
  nodeEnv: "development" | "test" | "production";
  port: number;
  databaseUrl: string;
  databaseDirectUrl: string | undefined;
  allowedOrigins: string[];
  publicWebUrl: string | undefined;
  evalMode: boolean;
  sessionTtlHours: number;
  bodyLimitBytes: number;
  yjsUpdateLimitBytes: number;
  yjsSyncStep2LimitBytes: number;
  maxObjectsPerBoard: number;
  wsFlushIntervalMs: number;
  compactEveryUpdates: number;
  compactIdleMs: number;
  aiBaseUrl: string;
  aiApiKey: string | undefined;
  aiModel: string | undefined;
  aiFallbackModels: string[];
  aiMaxTokens: number;
  aiJobsPerMinPerUser: number;
  aiJobsPerBoardConcurrent: number;
  logLevel: LogLevel;
  redisUrl: string | undefined;
  processRole: ProcessRole;
  databaseUrlWorker: string | undefined;
  workerConcurrency: number;
  aiJobTimeoutMs: number;
  snapshotKeep: number;
  updateTailKeep: number;
  versionAutoKeep: number;
  boardStorageWarnBytes: number;
  wsMaxMsgPerSec: number;
}

export interface ConfigIssue {
  path: string;
  message: string;
}

export class ConfigError extends Error {
  readonly issues: ConfigIssue[];

  constructor(issues: ConfigIssue[]) {
    super(
      `Invalid backend configuration: ${issues
        .map((issue) => `${issue.path || "(root)"}: ${issue.message}`)
        .join("; ")}`,
    );
    this.name = "ConfigError";
    this.issues = issues;
  }
}

function intField(defaultValue: number, min: number, max: number) {
  return z.preprocess(
    (value) => (value === undefined ? String(defaultValue) : value),
    z
      .string()
      .regex(/^\d+$/, "must be an integer")
      .transform((value) => Number(value))
      .pipe(z.number().int("must be an integer").min(min).max(max)),
  );
}

function boolField(defaultValue: boolean) {
  return z.preprocess(
    (value) => (value === undefined ? String(defaultValue) : value),
    z
      .string()
      .refine((value) => value === "true" || value === "false", "must be true or false")
      .transform((value) => value === "true"),
  );
}

function isPostgresUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "postgres:" || url.protocol === "postgresql:";
  } catch {
    return false;
  }
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.origin === value;
  } catch {
    return false;
  }
}

function isRedisUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "redis:" || url.protocol === "rediss:";
  } catch {
    return false;
  }
}

const postgresUrlSchema = z
  .string()
  .refine(isPostgresUrl, "must be a postgres:// or postgresql:// URL");

const optionalPostgresUrlSchema = postgresUrlSchema.optional();
const optionalHttpUrlSchema = z.string().refine(isHttpUrl, "must be an http(s) URL").optional();
const optionalStringSchema = z.string().min(1).optional();

const originSchema = z
  .string()
  .refine(isOrigin, "must be an http(s) origin without path, query or trailing slash");

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: intField(8080, 1, 65_535),
    DATABASE_URL: postgresUrlSchema,
    DATABASE_DIRECT_URL: optionalPostgresUrlSchema,
    ALLOWED_ORIGINS: z.preprocess(
      (value) =>
        value === undefined
          ? []
          : String(value)
              .split(",")
              .map((entry) => entry.trim())
              .filter((entry) => entry.length > 0),
      z.array(originSchema),
    ),
    PUBLIC_WEB_URL: optionalHttpUrlSchema,
    EVAL_MODE: boolField(false),
    SESSION_TTL_HOURS: intField(168, 1, 2_147_483_647),
    BODY_LIMIT_BYTES: intField(262_144, 1, 2_147_483_647),
    YJS_UPDATE_LIMIT_BYTES: intField(1_048_576, 1, 2_147_483_647),
    YJS_SYNC_STEP2_LIMIT_BYTES: intField(5_242_880, 1, 2_147_483_647),
    MAX_OBJECTS_PER_BOARD: intField(10_000, 1, 2_147_483_647),
    WS_FLUSH_INTERVAL_MS: intField(100, 1, 600_000),
    COMPACT_EVERY_UPDATES: intField(200, 1, 2_147_483_647),
    COMPACT_IDLE_MS: intField(30_000, 1, 2_147_483_647),
    AI_BASE_URL: z
      .string()
      .refine(isHttpUrl, "must be an http(s) URL")
      .default("https://openrouter.ai/api/v1"),
    AI_API_KEY: optionalStringSchema,
    AI_MODEL: optionalStringSchema,
    AI_FALLBACK_MODELS: z.preprocess(
      (value) =>
        value === undefined
          ? []
          : String(value)
              .split(",")
              .map((entry) => entry.trim())
              .filter((entry) => entry.length > 0),
      z.array(z.string().min(1)),
    ),
    AI_MAX_TOKENS: intField(2_000, 1, 2_147_483_647),
    AI_JOBS_PER_MIN_PER_USER: intField(10, 1, 2_147_483_647),
    AI_JOBS_PER_BOARD_CONCURRENT: intField(3, 1, 2_147_483_647),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    REDIS_URL: z
      .string()
      .refine(isRedisUrl, "must be a redis:// or rediss:// URL")
      .optional(),
    PROCESS_ROLE: z.enum(["api", "worker", "all"]).default("all"),
    DATABASE_URL_WORKER: optionalPostgresUrlSchema,
    WORKER_CONCURRENCY: intField(2, 1, 1_000),
    AI_JOB_TIMEOUT_MS: intField(90_000, 1, 2_147_483_647),
    SNAPSHOT_KEEP: intField(3, 0, 10_000),
    UPDATE_TAIL_KEEP: intField(1_000, 0, 10_000_000),
    VERSION_AUTO_KEEP: intField(50, 0, 10_000),
    BOARD_STORAGE_WARN_BYTES: intField(26_214_400, 1, 2_147_483_647),
    WS_MAX_MSG_PER_SEC: intField(100, 1, 100_000),
  })
  .superRefine((value, ctx) => {
    if (
      (value.PROCESS_ROLE === "worker" || value.PROCESS_ROLE === "all") &&
      value.DATABASE_URL_WORKER === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["DATABASE_URL_WORKER"],
        message: "is required when PROCESS_ROLE is worker or all",
      });
    }
  });

type ParsedEnv = z.infer<typeof envSchema>;

function normalizeEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const output: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) {
      output[key] = undefined;
      continue;
    }
    const trimmed = value.trim();
    output[key] = trimmed.length === 0 ? undefined : trimmed;
  }
  return output;
}

function toConfig(parsed: ParsedEnv): BackendConfig {
  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    databaseUrl: parsed.DATABASE_URL,
    databaseDirectUrl: parsed.DATABASE_DIRECT_URL,
    allowedOrigins: parsed.ALLOWED_ORIGINS,
    publicWebUrl: parsed.PUBLIC_WEB_URL,
    evalMode: parsed.EVAL_MODE,
    sessionTtlHours: parsed.SESSION_TTL_HOURS,
    bodyLimitBytes: parsed.BODY_LIMIT_BYTES,
    yjsUpdateLimitBytes: parsed.YJS_UPDATE_LIMIT_BYTES,
    yjsSyncStep2LimitBytes: parsed.YJS_SYNC_STEP2_LIMIT_BYTES,
    maxObjectsPerBoard: parsed.MAX_OBJECTS_PER_BOARD,
    wsFlushIntervalMs: parsed.WS_FLUSH_INTERVAL_MS,
    compactEveryUpdates: parsed.COMPACT_EVERY_UPDATES,
    compactIdleMs: parsed.COMPACT_IDLE_MS,
    aiBaseUrl: parsed.AI_BASE_URL,
    aiApiKey: parsed.AI_API_KEY,
    aiModel: parsed.AI_MODEL,
    aiFallbackModels: parsed.AI_FALLBACK_MODELS,
    aiMaxTokens: parsed.AI_MAX_TOKENS,
    aiJobsPerMinPerUser: parsed.AI_JOBS_PER_MIN_PER_USER,
    aiJobsPerBoardConcurrent: parsed.AI_JOBS_PER_BOARD_CONCURRENT,
    logLevel: parsed.LOG_LEVEL,
    redisUrl: parsed.REDIS_URL,
    processRole: parsed.PROCESS_ROLE,
    databaseUrlWorker: parsed.DATABASE_URL_WORKER,
    workerConcurrency: parsed.WORKER_CONCURRENCY,
    aiJobTimeoutMs: parsed.AI_JOB_TIMEOUT_MS,
    snapshotKeep: parsed.SNAPSHOT_KEEP,
    updateTailKeep: parsed.UPDATE_TAIL_KEEP,
    versionAutoKeep: parsed.VERSION_AUTO_KEEP,
    boardStorageWarnBytes: parsed.BOARD_STORAGE_WARN_BYTES,
    wsMaxMsgPerSec: parsed.WS_MAX_MSG_PER_SEC,
  };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): BackendConfig {
  const normalized = normalizeEnv(env);
  const result = envSchema.safeParse(normalized);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    }));
    throw new ConfigError(issues);
  }
  return toConfig(result.data);
}
