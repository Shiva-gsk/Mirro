import { pathToFileURL } from "node:url";
import pg from "pg";
import { buildApp } from "./app.js";
import { loadConfig, type BackendConfig } from "./config.js";

export const backendName = "@mirro/backend";

export async function startBackend(config: BackendConfig = loadConfig()) {
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: 10,
    connectionTimeoutMillis: 5_000,
  });
  const app = buildApp({ config, pool });
  await app.listen({ port: config.port, host: "0.0.0.0" });

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) {
      return;
    }
    closing = true;
    app.log.info({ signal }, "shutting down backend");
    try {
      await app.close();
    } catch (error) {
      app.log.error({ error_name: error instanceof Error ? error.name : "unknown" }, "shutdown failed");
    }
  };

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  return { app, pool, config };
}

async function main(): Promise<void> {
  await startBackend();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "unknown startup error";
    console.error(message);
    process.exitCode = 1;
  });
}
