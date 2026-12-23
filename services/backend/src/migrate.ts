import { pathToFileURL } from "node:url";
import { runMigrations } from "./migrations.js";

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("Set DATABASE_DIRECT_URL or DATABASE_URL to run migrations");
  }
  const result = await runMigrations({ connectionString });
  for (const file of result.applied) {
    console.log(`applied ${file}`);
  }
  for (const file of result.skipped) {
    console.log(`skipped ${file}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "unknown migration error";
    console.error(message);
    process.exitCode = 1;
  });
}
