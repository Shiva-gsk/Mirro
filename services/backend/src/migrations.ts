import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL("../../../infra/migrations", import.meta.url));

export interface MigrationsOptions {
  connectionString: string;
  migrationsDir?: string;
}

export interface RunMigrationsResult {
  applied: string[];
  skipped: string[];
}

export interface CheckMigrationsResult {
  ok: boolean;
  missing: string[];
  mismatched: string[];
}

function checksumOf(contents: Buffer): string {
  return createHash("sha256").update(contents).digest("hex");
}

function migrationFiles(migrationsDir: string): string[] {
  const files = readdirSync(migrationsDir)
    .filter((entry) => entry.endsWith(".sql"))
    .sort();
  if (files.length === 0) {
    throw new Error(`No .sql migration files found in ${migrationsDir}`);
  }
  return files;
}

export async function runMigrations({
  connectionString,
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
}: MigrationsOptions): Promise<RunMigrationsResult> {
  if (!connectionString) {
    throw new Error("connectionString is required");
  }

  const files = migrationFiles(migrationsDir);
  const client = new pg.Client({ connectionString });
  await client.connect();
  const applied: string[] = [];
  const skipped: string[] = [];

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        name text NOT NULL,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    for (const file of files) {
      const version = file.replace(/\.sql$/, "");
      const contents = readFileSync(path.join(migrationsDir, file));
      const checksum = checksumOf(contents);
      const existing = await client.query(
        "SELECT checksum FROM schema_migrations WHERE version = $1",
        [version],
      );
      const existingRow = existing.rows[0] as { checksum: string } | undefined;

      if (existingRow) {
        if (existingRow.checksum !== checksum) {
          throw new Error(`Migration ${file} was modified after it was applied (checksum mismatch)`);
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
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`Migration ${file} failed: ${detail}`, { cause: error });
      }
    }
  } finally {
    await client.end();
  }

  return { applied, skipped };
}

export async function checkMigrations({
  connectionString,
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
}: MigrationsOptions): Promise<CheckMigrationsResult> {
  if (!connectionString) {
    throw new Error("connectionString is required");
  }

  const files = migrationFiles(migrationsDir);
  const client = new pg.Client({ connectionString });
  await client.connect();

  try {
    const table = await client.query(
      "SELECT to_regclass('public.schema_migrations') AS name",
    );
    const tableName = (table.rows[0] as { name: string | null } | undefined)?.name;
    if (!tableName) {
      return { ok: false, missing: files, mismatched: [] };
    }

    const rows = await client.query("SELECT version, checksum FROM schema_migrations");
    const applied = new Map<string, string>();
    for (const row of rows.rows as Array<{ version: string; checksum: string }>) {
      applied.set(row.version, row.checksum);
    }

    const missing: string[] = [];
    const mismatched: string[] = [];
    for (const file of files) {
      const version = file.replace(/\.sql$/, "");
      const recorded = applied.get(version);
      if (recorded === undefined) {
        missing.push(file);
        continue;
      }
      const checksum = checksumOf(readFileSync(path.join(migrationsDir, file)));
      if (recorded !== checksum) {
        mismatched.push(file);
      }
    }

    return { ok: missing.length === 0 && mismatched.length === 0, missing, mismatched };
  } finally {
    await client.end();
  }
}
