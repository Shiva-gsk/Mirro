import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import pg from "pg";

const { Client } = pg;

const RETRY_MS = 250;
const READY_TIMEOUT_MS = 60_000;

function docker(args) {
  return execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function canConnect(connectionString) {
  const client = new Client({ connectionString });
  try {
    await client.connect();
    await client.query("SELECT 1");
    await client.end();
    return true;
  } catch {
    await client.end().catch(() => {});
    return false;
  }
}

async function waitForDatabase(connectionString) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await canConnect(connectionString)) {
      return;
    }
    await sleep(RETRY_MS);
  }
  throw new Error(`PostgreSQL did not accept connections within ${READY_TIMEOUT_MS} ms`);
}

async function createDatabaseFromAdmin(adminUrl, dbName) {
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

async function ephemeralDockerDatabase() {
  try {
    docker(["info", "--format", "{{.ServerVersion}}"]);
  } catch (error) {
    throw new Error(
      `Migrations tests need PostgreSQL: set TEST_DATABASE_URL or start Docker. (${error.message})`,
      { cause: error },
    );
  }

  const container = `mirro-migrations-${process.pid}-${Date.now()}`.toLowerCase();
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
    if (!portMatch) {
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

async function externalDatabase() {
  const adminUrl = process.env.TEST_DATABASE_URL;
  const dbName = `mirro_test_${process.pid}_${randomBytes(4).toString("hex")}`.toLowerCase();
  await waitForDatabase(adminUrl);
  const url = await createDatabaseFromAdmin(adminUrl, dbName);
  return {
    url,
    adminUrl,
    dbName,
    removeContainer: null,
  };
}

/**
 * Creates a throwaway, empty database for one migration test run.
 * Uses TEST_DATABASE_URL when provided, otherwise starts an ephemeral postgres:16 container.
 */
export async function createTestDatabase() {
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

let savepointCounter = 0;

/**
 * Runs a query expected to fail and returns the error while keeping the transaction usable.
 */
export async function queryFails(client, sql, params = []) {
  const savepoint = `mirro_sp_${++savepointCounter}`;
  await client.query(`SAVEPOINT ${savepoint}`);
  let error = null;
  try {
    await client.query(sql, params);
  } catch (caught) {
    error = caught;
  }
  await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
  if (!error) {
    throw new Error(`Expected query to fail: ${sql}`);
  }
  return error;
}

export async function withTransaction(pool, callback) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await callback(client);
  } finally {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Connection may already be closed.
    }
    client.release();
  }
}

export async function seedBoard(client) {
  const ids = {
    user: randomBytes(16).toString("hex"),
    otherUser: randomBytes(16).toString("hex"),
    workspace: randomBytes(16).toString("hex"),
    board: randomBytes(16).toString("hex"),
  };

  const formatUuid = (hex) =>
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;

  const user = formatUuid(ids.user);
  const otherUser = formatUuid(ids.otherUser);
  const workspace = formatUuid(ids.workspace);
  const board = formatUuid(ids.board);

  await client.query("INSERT INTO users (id, display_name) VALUES ($1, 'User One')", [user]);
  await client.query("INSERT INTO users (id, display_name) VALUES ($1, 'User Two')", [otherUser]);
  await client.query("INSERT INTO workspaces (id, name, created_by) VALUES ($1, 'Workspace', $2)", [
    workspace,
    user,
  ]);
  await client.query(
    "INSERT INTO boards (id, workspace_id, name, created_by) VALUES ($1, $2, 'Board', $3)",
    [board, workspace, user],
  );

  return { user, otherUser, workspace, board };
}
