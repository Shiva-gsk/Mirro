import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkMigrations, runMigrations } from "../src/migrations.js";
import { createTestDatabase, type TestDatabase } from "./helpers/db.js";

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

describe("backend migrations", () => {
  it("reports all migrations as missing on a fresh database", async () => {
    const status = await checkMigrations({ connectionString: database.url });
    expect(status).toEqual({
      ok: false,
      missing: ["001_initial.sql"],
      mismatched: [],
    });
  });

  it("applies migrations from empty, is idempotent, and reports ready", async () => {
    const first = await runMigrations({ connectionString: database.url });
    expect(first).toEqual({ applied: ["001_initial.sql"], skipped: [] });

    const second = await runMigrations({ connectionString: database.url });
    expect(second).toEqual({ applied: [], skipped: ["001_initial.sql"] });

    const status = await checkMigrations({ connectionString: database.url });
    expect(status).toEqual({ ok: true, missing: [], mismatched: [] });
  });

  it("detects checksum drift and refuses to apply a modified migration", async () => {
    const { default: pg } = await import("pg");
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      await client.query("UPDATE schema_migrations SET checksum = $1 WHERE version = $2", [
        "deadbeef",
        "001_initial",
      ]);
    } finally {
      await client.end();
    }

    const status = await checkMigrations({ connectionString: database.url });
    expect(status).toEqual({ ok: false, missing: [], mismatched: ["001_initial.sql"] });

    await expect(runMigrations({ connectionString: database.url })).rejects.toThrow(/checksum/i);

    const restore = new pg.Client({ connectionString: database.url });
    await restore.connect();
    try {
      // Restore the real checksum so later tests see a ready database.
      const fresh = await runMigrationsChecksum();
      await restore.query("UPDATE schema_migrations SET checksum = $1 WHERE version = $2", [
        fresh,
        "001_initial",
      ]);
    } finally {
      await restore.end();
    }

    const restored = await checkMigrations({ connectionString: database.url });
    expect(restored.ok).toBe(true);
  });

  it("rolls back a failed migration and does not record it", async () => {
    const { default: pg } = await import("pg");
    const { createHash } = await import("node:crypto");
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");

    const migrationsDir = mkdtempSync(path.join(tmpdir(), "mirro-migrations-"));
    const initialPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../../infra/migrations/001_initial.sql",
    );
    const original = readFileSync(initialPath);
    const originalChecksum = createHash("sha256").update(original).digest("hex");
    writeFileSync(path.join(migrationsDir, "001_initial.sql"), original);
    writeFileSync(
      path.join(migrationsDir, "002_broken.sql"),
      "CREATE TABLE should_roll_back (id integer);\nSELECT * FROM table_that_does_not_exist;\n",
    );

    const freshDatabase = await createTestDatabase();
    try {
      await expect(
        runMigrations({ connectionString: freshDatabase.url, migrationsDir }),
      ).rejects.toThrow(/002_broken\.sql failed/);

      const client = new pg.Client({ connectionString: freshDatabase.url });
      await client.connect();
      try {
        const rows = await client.query("SELECT version, checksum FROM schema_migrations");
        expect(rows.rows).toEqual([{ version: "001_initial", checksum: originalChecksum }]);
        const table = await client.query("SELECT to_regclass('public.should_roll_back') AS name");
        expect(table.rows[0].name).toBeNull();
      } finally {
        await client.end();
      }
    } finally {
      rmSync(migrationsDir, { recursive: true, force: true });
      await freshDatabase.drop();
    }
  });
});

async function runMigrationsChecksum(): Promise<string> {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { createHash } = await import("node:crypto");
  const initialPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../infra/migrations/001_initial.sql",
  );
  return createHash("sha256").update(readFileSync(initialPath)).digest("hex");
}
