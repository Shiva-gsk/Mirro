import { pathToFileURL } from "node:url";
import pg from "pg";
import { sweepPendingAiJobs } from "./ai/sweeper.js";
import { createFakeAiProvider, createOpenRouterProvider } from "./ai/worker/provider.js";
import { processNextAiJob } from "./ai/worker/runner.js";
import { buildApp } from "./app.js";
import { loadConfig, type BackendConfig } from "./config.js";
import { createMutationGateway } from "./gateway/mutation-gateway.js";
import { createRealtime } from "./realtime/server.js";

export const backendName = "@mirro/backend";

export async function startBackend(config: BackendConfig = loadConfig()) {
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: 10,
    connectionTimeoutMillis: 5_000,
  });
  const realtime = config.processRole === "worker" ? undefined : createRealtime({ pool, config });
  const app = buildApp({ config, pool, ...(realtime ? { realtime } : {}) });
  await app.listen({ port: config.port, host: "0.0.0.0" });
  if (realtime) {
    realtime.attach(app.server);
  }

  let workerPool: pg.Pool | undefined;
  let workerTimer: ReturnType<typeof setInterval> | undefined;
  let sweeperTimer: ReturnType<typeof setInterval> | undefined;

  if (config.processRole === "worker" || config.processRole === "all") {
    workerPool = new pg.Pool({
      connectionString: config.databaseUrlWorker ?? config.databaseUrl,
      max: config.workerConcurrency + 2,
      connectionTimeoutMillis: 5_000,
    });
    const provider =
      config.aiApiKey && config.aiModel
        ? createOpenRouterProvider({
            baseUrl: config.aiBaseUrl,
            apiKey: config.aiApiKey,
            model: config.aiModel,
            fallbackModels: config.aiFallbackModels,
            maxTokens: config.aiMaxTokens,
          })
        : createFakeAiProvider();

    let workerBusy = false;
    workerTimer = setInterval(() => {
      if (workerBusy) return;
      workerBusy = true;
      void processNextAiJob(workerPool!, provider, config)
        .catch(() => undefined)
        .finally(() => {
          workerBusy = false;
        });
    }, 500);
  }

  if (config.processRole === "api" || config.processRole === "all") {
    const gateway = createMutationGateway({ pool, ...(realtime ? { realtime } : {}) });
    let sweeping = false;
    sweeperTimer = setInterval(() => {
      if (sweeping) return;
      sweeping = true;
      void sweepPendingAiJobs(pool, gateway)
        .catch(() => undefined)
        .finally(() => {
          sweeping = false;
        });
    }, 2_000);
  }

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) {
      return;
    }
    closing = true;
    app.log.info({ signal }, "shutting down backend");
    try {
      if (workerTimer) clearInterval(workerTimer);
      if (sweeperTimer) clearInterval(sweeperTimer);
      await workerPool?.end();
      await realtime?.destroy();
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
