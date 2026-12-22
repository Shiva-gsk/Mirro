import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";

const { Client } = pg;

const defaultMigrationsDir = path.dirname(fileURLToPath(import.meta.url));

function checksumOf(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

function migrationFiles(migrationsDir) {
  const files = readdirSync(migrationsDir)
    .filter((entry) => entry.endsWith(".sql"))
    .sort();
  if (files.length === 0) {
    throw new Error(`No .sql migration files found in ${migrationsDir}`);
  }
  return files;
}

/**
 * Applies pending SQL migrations in lexicographic filename order.
 * Each migration and its schema_migrations row commit atomically.
 * Already-applied files are verified by checksum and skipped.
 *
 * @param {{ connectionString: string, migrationsDir?: string }} options
 * @returns {Promise<{ applied: string[], skipped: string[] }>}
 */
export async function applyMigrations({ connectionString, migrationsDir = defaultMigrationsDir }) {
  if (!connectionString) {
    throw new Error("connectionString is required");
  }

  const client = new Client({ connectionString });
  await client.connect();
  const applied = [];
  const skipped = [];

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        name text NOT NULL,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    for (const file of migrationFiles(migrationsDir)) {
      const version = file.replace(/\.sql$/, "");
      const contents = readFileSync(path.join(migrationsDir, file));
      const checksum = checksumOf(contents);
      const existing = await client.query(
        "SELECT checksum FROM schema_migrations WHERE version = $1",
        [version],
      );

      if (existing.rowCount > 0) {
        if (existing.rows[0].checksum !== checksum) {
          throw new Error(
            `Migration ${file} was modified after it was applied (checksum mismatch: expected ${existing.rows[0].checksum}, found ${checksum})`,
          );
        }
        skipped.push(file);
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(contents.toString("utf8"));
        await client.query(
          "INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
          [version, file, checksum],
        );
        await client.query("COMMIT");
        applied.push(file);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${error.message}`, { cause: error });
      }
    }
  } finally {
    await client.end();
  }

  return { applied, skipped };
}

async function main() {
  const connectionString = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("Set DATABASE_DIRECT_URL or DATABASE_URL to run migrations");
  }
  const result = await applyMigrations({ connectionString });
  for (const file of result.applied) {
    console.log(`applied ${file}`);
  }
  for (const file of result.skipped) {
    console.log(`skipped ${file}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
