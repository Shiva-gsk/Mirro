import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../src/migrations.js";
import { BoardPersistQueue, commitBatch } from "../src/realtime/persist-queue.js";
import { createPool, createTestDatabase, type TestDatabase } from "./helpers/db.js";

let database: TestDatabase;
let boardId: string;

beforeAll(async () => {
  database = await createTestDatabase();
  await runMigrations({ connectionString: database.url });

  const pool = createPool(database.url);
  try {
    const user = await pool.query(
      `INSERT INTO users (display_name)
       VALUES ('Persist Test')
       RETURNING id`,
    );
    const userId = user.rows[0].id as string;
    const workspace = await pool.query(
      `INSERT INTO workspaces (name, created_by)
       VALUES ('Persist Test', $1)
       RETURNING id`,
      [userId],
    );
    const workspaceId = workspace.rows[0].id as string;
    const board = await pool.query(
      `INSERT INTO boards (workspace_id, name, created_by)
       VALUES ($1, 'Persist Test', $2)
       RETURNING id`,
      [workspaceId, userId],
    );
    boardId = board.rows[0].id as string;
  } finally {
    await pool.end();
  }
});

afterAll(async () => {
  if (database) {
    await database.drop();
  }
});

describe("board persist queue", () => {
  it("commits gap-free sequences and dedupes repeated update IDs", async () => {
    const pool = createPool(database.url);
    try {
      const first = await commitBatch(pool, boardId, [
        { updateId: "update-a", payload: Buffer.from([1, 2]), origin: "user" },
        { updateId: "update-b", payload: Buffer.from([3, 4]), origin: "user" },
      ]);
      expect(first.committed.map((entry) => entry.sequence)).toEqual(["1", "2"]);

      const duplicate = await commitBatch(pool, boardId, [
        { updateId: "update-a", payload: Buffer.from([9, 9]), origin: "eval" },
        { updateId: "update-a", payload: Buffer.from([9, 9]), origin: "eval" },
        { updateId: "update-c", payload: Buffer.from([5, 6]), origin: "user" },
      ]);
      expect(duplicate.committed.map((entry) => entry.sequence)).toEqual(["3"]);
      expect(duplicate.duplicates).toEqual(["update-a", "update-a"]);

      const rows = await pool.query(
        `SELECT sequence, update_id, payload
         FROM board_updates
         WHERE board_id = $1
         ORDER BY sequence`,
        [boardId],
      );
      expect(rows.rows.map((row) => Number(row.sequence))).toEqual([1, 2, 3]);
      expect(rows.rows.map((row) => row.update_id)).toEqual(["update-a", "update-b", "update-c"]);
    } finally {
      await pool.end();
    }
  });

  it("drains a FIFO queue once and reports only committed entries", async () => {
    const pool = createPool(database.url);
    try {
      await pool.query("DELETE FROM board_updates WHERE board_id = $1", [boardId]);
      await pool.query("UPDATE boards SET last_sequence = 0 WHERE id = $1", [boardId]);

      const committed: Array<{ updateId: string; sequence: string }> = [];
      const queue = new BoardPersistQueue({
        pool,
        boardId,
        maxBatchSize: 2,
        onCommitted(result) {
          committed.push(...result.committed);
        },
      });

      queue.enqueue({ updateId: "fifo-a", payload: Buffer.from([1]), origin: "user" });
      queue.enqueue({ updateId: "fifo-b", payload: Buffer.from([2]), origin: "user" });
      queue.enqueue({ updateId: "fifo-a", payload: Buffer.from([9]), origin: "eval" });
      await queue.flush();

      expect(committed.map((entry) => entry.sequence)).toEqual(["1", "2"]);
      expect(committed.map((entry) => entry.updateId)).toEqual(["fifo-a", "fifo-b"]);
    } finally {
      await pool.end();
    }
  });
});
