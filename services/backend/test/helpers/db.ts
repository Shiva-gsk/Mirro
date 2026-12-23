import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import pg from "pg";

const { Client } = pg;

const RETRY_MS = 250;
const READY_TIMEOUT_MS = 60_000;

function docker(args: string[]): string {
  return execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function canConnect(connectionString: string): Promise<boolean> {
  const client = new Client({ connectionString });
  try {
    await client.connect();
    await client.query("SELECT 1");
    await client.end();
    return true;
  } catch {
    await client.end().catch(() => undefined);
    return false;
  }
}

async function waitForDatabase(connectionString: string): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await canConnect(connectionString)) {
      return;
    }
    await sleep(RETRY_MS);
  }
  throw new Error(`PostgreSQL did not accept connections within ${READY_TIMEOUT_MS} ms`);
}

async function createDatabaseFromAdmin(adminUrl: string, dbName: string): Promise<string> {
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
}

interface EphemeralDatabase {
  url: string;
  adminUrl: string;
  dbName: string;
  removeContainer: (() => void) | null;
}

async function ephemeralDockerDatabase(): Promise<EphemeralDatabase> {
  try {
    docker(["info", "--format", "{{.ServerVersion}}"]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Backend database tests need PostgreSQL: set TEST_DATABASE_URL or start Docker. (${message})`,
      { cause: error },
    );
  }

  const container = `mirro-backend-${process.pid}-${Date.now()}`.toLowerCase();
  const dbName = `mirro_test_${randomBytes(4).toString("hex")}`;
  docker([
    "run",
    "--rm",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_USER=mirro",
    "-e",
    "POSTGRES_PASSWORD=mirro",
    "-e",
    `POSTGRES_DB=${dbName}`,
    "-p",
    "127.0.0.1::5432",
    "postgres:16",
  ]);

  const removeContainer = () => {
    try {
      docker(["rm", "-f", container]);
    } catch {
      // Already removed or Docker is gone.
    }
  };

  try {
    const portLine = docker(["port", container, "5432/tcp"]);
    const portMatch = /:(\d+)\s*$/m.exec(portLine);
    if (!portMatch?.[1]) {
      throw new Error(`Could not parse published PostgreSQL port from: ${portLine}`);
    }
    const port = portMatch[1];
    const baseUrl = `postgres://mirro:mirro@127.0.0.1:${port}/${dbName}`;
    await waitForDatabase(baseUrl);
    return { url: baseUrl, adminUrl: baseUrl, dbName, removeContainer };
  } catch (error) {
    removeContainer();
    throw error;
  }
}

async function externalDatabase(): Promise<EphemeralDatabase> {
  const adminUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl) {
    throw new Error("TEST_DATABASE_URL is not set");
  }
  const dbName = `mirro_test_${process.pid}_${randomBytes(4).toString("hex")}`.toLowerCase();
  await waitForDatabase(adminUrl);
  const url = await createDatabaseFromAdmin(adminUrl, dbName);
  return { url, adminUrl, dbName, removeContainer: null };
}

export interface TestDatabase {
  url: string;
  drop(): Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const database = process.env.TEST_DATABASE_URL
    ? await externalDatabase()
    : await ephemeralDockerDatabase();

  return {
    url: database.url,
    async drop() {
      if (database.removeContainer) {
        database.removeContainer();
        return;
      }
      const admin = new Client({ connectionString: database.adminUrl });
      await admin.connect();
      try {
        await admin.query(`DROP DATABASE IF EXISTS "${database.dbName}" WITH (FORCE)`);
      } finally {
        await admin.end();
      }
    },
  };
}

export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 2_000,
  });
}

/** Local URL that no PostgreSQL server listens on. */
export function unreachableDatabaseUrl(): string {
  return "postgres://mirro:mirro@127.0.0.1:1/mirro_unreachable";
}
