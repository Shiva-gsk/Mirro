import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import { applyMigrations } from "../../../infra/migrations/apply.mjs";
import { createTestDatabase, seedBoard } from "../../migrations/helpers.mjs";
import { BOARD_UPDATES_CHANNEL, BoardPersistQueue, commitBatch } from "./persist-queue.mjs";

const { Client, Pool } = pg;
const execFileAsync = promisify(execFile);
const workerPath = fileURLToPath(new URL("./persist-worker.mjs", import.meta.url));

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function withBoard(callback) {
  const client = await pool.connect();
  let board;
  try {
    board = await seedBoard(client);
  } finally {
    client.release();
  }
  return callback(board);
}

let database;
let pool;

before(async () => {
  database = await createTestDatabase();
  const result = await applyMigrations({ connectionString: database.url });
  assert.ok(result.applied.includes("001_initial.sql"));
  pool = new Pool({ connectionString: database.url });
});

after(async () => {
  await pool?.end();
  await database?.drop();
});

test("BoardPersistQueue commits FIFO batches and commitBatch dedupes re-sends", async () => {
  await withBoard(async (board) => {
    const committed = [];
    const batchSizes = [];
    const queue = new BoardPersistQueue({
      pool,
      boardId: board.board,
      maxBatchSize: 2,
      onCommitted(result) {
        batchSizes.push(result.committed.length);
        committed.push(...result.committed);
      },
    });
    const payloads = new Map();
    for (let index = 1; index <= 5; index += 1) {
      const updateId = `batch-u${index}`;
      const payload = Buffer.from([index, 0, 255, 128, index * 3]);
      payloads.set(updateId, payload);
      queue.enqueue({ updateId, payload, origin: "user" });
    }
    await queue.flush();

    assert.deepEqual(batchSizes, [2, 2, 1]);
    assert.deepEqual(
      committed.map((entry) => entry.updateId),
      ["batch-u1", "batch-u2", "batch-u3", "batch-u4", "batch-u5"],
    );
    assert.deepEqual(
      committed.map((entry) => entry.sequence),
      [1, 2, 3, 4, 5],
    );

    const rows = await pool.query(
      "SELECT update_id, sequence, payload, origin, actor_id FROM board_updates WHERE board_id = $1 ORDER BY sequence",
      [board.board],
    );
    assert.deepEqual(
      rows.rows.map((row) => row.update_id),
      ["batch-u1", "batch-u2", "batch-u3", "batch-u4", "batch-u5"],
    );
    assert.deepEqual(
      rows.rows.map((row) => Number(row.sequence)),
      [1, 2, 3, 4, 5],
    );
    for (const row of rows.rows) {
      assert.equal(Buffer.compare(row.payload, payloads.get(row.update_id)), 0);
      assert.equal(row.origin, "user");
      assert.equal(row.actor_id, null);
    }
    const boardRow = await pool.query(
      "SELECT last_sequence FROM boards WHERE id = $1",
      [board.board],
    );
    assert.equal(Number(boardRow.rows[0].last_sequence), 5);

    const mixed = await commitBatch(pool, board.board, [
      { updateId: "batch-u2", payload: Buffer.from("duplicate"), origin: "user" },
      { updateId: "batch-u6", payload: Buffer.from([6, 1, 2]), origin: "user" },
    ]);
    assert.deepEqual(mixed.duplicates, ["batch-u2"]);
    assert.deepEqual(mixed.committed, [{ updateId: "batch-u6", sequence: 6 }]);

    const duplicateOnly = await commitBatch(pool, board.board, [
      { updateId: "batch-u1", payload: Buffer.from("duplicate"), origin: "user" },
    ]);
    assert.deepEqual(duplicateOnly, { committed: [], duplicates: ["batch-u1"] });

    const after = await pool.query(
      "SELECT update_id, sequence FROM board_updates WHERE board_id = $1 ORDER BY sequence",
      [board.board],
    );
    assert.equal(after.rowCount, 6);
    assert.deepEqual(
      after.rows.map((row) => Number(row.sequence)),
      [1, 2, 3, 4, 5, 6],
    );
    const boardAfter = await pool.query(
      "SELECT last_sequence FROM boards WHERE id = $1",
      [board.board],
    );
    assert.equal(Number(boardAfter.rows[0].last_sequence), 6);
  });
});

test("commitBatch drops repeated update_ids within one batch, preserving the first", async () => {
  await withBoard(async (board) => {
    const result = await commitBatch(pool, board.board, [
      { updateId: "inline-1", payload: Buffer.from("first-payload"), origin: "user", actorId: board.user },
      { updateId: "inline-2", payload: Buffer.from("second-payload"), origin: "user", actorId: board.otherUser },
      { updateId: "inline-1", payload: Buffer.from("duplicate-payload"), origin: "user", actorId: board.user },
    ]);
    assert.deepEqual(result, {
      committed: [
        { updateId: "inline-1", sequence: 1 },
        { updateId: "inline-2", sequence: 2 },
      ],
      duplicates: ["inline-1"],
    });
    const rows = await pool.query(
      "SELECT update_id, sequence, payload, actor_id FROM board_updates WHERE board_id = $1 ORDER BY sequence",
      [board.board],
    );
    assert.equal(rows.rowCount, 2);
    assert.equal(Buffer.from(rows.rows[0].payload).toString(), "first-payload");
    assert.equal(rows.rows[0].actor_id, board.user);
    assert.equal(rows.rows[1].actor_id, board.otherUser);
    const boardRow = await pool.query(
      "SELECT last_sequence FROM boards WHERE id = $1",
      [board.board],
    );
    assert.equal(Number(boardRow.rows[0].last_sequence), 2);
  });
});

test("commitBatch waits on the board row lock before allocating a sequence", async () => {
  await withBoard(async (board) => {
    const holder = await pool.connect();
    let inTransaction = false;
    try {
      await holder.query("BEGIN");
      inTransaction = true;
      await holder.query("SELECT last_sequence FROM boards WHERE id = $1 FOR UPDATE", [
        board.board,
      ]);
      await holder.query(
        "UPDATE boards SET last_sequence = last_sequence + 1 WHERE id = $1",
        [board.board],
      );
      await holder.query(
        "INSERT INTO board_updates (board_id, update_id, sequence, payload, origin) VALUES ($1, $2, 1, $3, 'user')",
        [board.board, "held-u1", Buffer.from("held")],
      );

      let settled = false;
      const pending = commitBatch(pool, board.board, [
        { updateId: "waiting-u2", payload: Buffer.from("waiting"), origin: "user" },
      ]).then((result) => {
        settled = true;
        return result;
      });
      await sleep(150);
      assert.equal(settled, false);
      await holder.query("COMMIT");
      inTransaction = false;

      const result = await pending;
      assert.deepEqual(result, {
        committed: [{ updateId: "waiting-u2", sequence: 2 }],
        duplicates: [],
      });
      const rows = await pool.query(
        "SELECT update_id, sequence FROM board_updates WHERE board_id = $1 ORDER BY sequence",
        [board.board],
      );
      assert.deepEqual(
        rows.rows.map((row) => [row.update_id, Number(row.sequence)]),
        [
          ["held-u1", 1],
          ["waiting-u2", 2],
        ],
      );
    } finally {
      if (inTransaction) {
        await holder.query("ROLLBACK").catch(() => {});
      }
      holder.release();
    }
  });
});

test("concurrent batches with the same update_id commit once and dedupe the other", async () => {
  await withBoard(async (board) => {
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const updateId = `race-${iteration}-${randomUUID()}`;
      const results = await Promise.all([
        commitBatch(pool, board.board, [
          { updateId, payload: Buffer.from("shared-bytes"), origin: "user" },
        ]),
        commitBatch(pool, board.board, [
          { updateId, payload: Buffer.from("shared-bytes"), origin: "user" },
        ]),
      ]);
      const commits = results.filter((result) => result.committed.length === 1);
      const dedupes = results.filter((result) => result.duplicates.length === 1);
      assert.equal(commits.length, 1);
      assert.equal(dedupes.length, 1);
      assert.deepEqual(commits[0].committed, [{ updateId, sequence: iteration + 1 }]);
      assert.deepEqual(dedupes[0], { committed: [], duplicates: [updateId] });
    }
    const rows = await pool.query(
      "SELECT update_id, sequence, payload FROM board_updates WHERE board_id = $1 ORDER BY sequence",
      [board.board],
    );
    assert.equal(rows.rowCount, 5);
    assert.deepEqual(
      rows.rows.map((row) => Number(row.sequence)),
      [1, 2, 3, 4, 5],
    );
    for (const row of rows.rows) {
      assert.equal(Buffer.from(row.payload).toString(), "shared-bytes");
    }
  });
});

test("two worker processes commit gap-free sequences in commit order with dedupe", async () => {
  await withBoard(async (board) => {
    const listener = new Client({ connectionString: database.url });
    await listener.connect();
    const notifications = [];
    listener.on("notification", (message) => {
      if (message.channel === BOARD_UPDATES_CHANNEL && message.payload !== undefined) {
        notifications.push(JSON.parse(message.payload));
      }
    });
    try {
      await listener.query(`LISTEN ${BOARD_UPDATES_CHANNEL}`);
      const count = 15;
      const sharedUpdateId = `shared-${randomUUID()}`;
      const startAt = Date.now() + 400;

      const runWorker = async (worker) => {
        const { stdout } = await execFileAsync(
          process.execPath,
          [
            workerPath,
            "--connectionString",
            database.url,
            "--boardId",
            board.board,
            "--worker",
            String(worker),
            "--count",
            String(count),
            "--maxBatchSize",
            String(worker === 0 ? 2 : 3),
            "--sharedUpdateId",
            sharedUpdateId,
            "--startAt",
            String(startAt),
          ],
          { timeout: 30_000 },
        );
        const line = stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
        return JSON.parse(line);
      };

      const results = await Promise.all([runWorker(0), runWorker(1)]);
      const total = 2 * count + 1;

      const deadline = Date.now() + 5000;
      while (notifications.length < total && Date.now() < deadline) {
        await sleep(20);
      }
      assert.equal(notifications.length, total);
      assert.deepEqual(
        notifications.map((notification) => notification.sequence),
        Array.from({ length: total }, (_, index) => index + 1),
      );
      assert.ok(notifications.every((notification) => notification.boardId === board.board));

      const rows = await pool.query(
        "SELECT update_id, sequence, payload FROM board_updates WHERE board_id = $1 ORDER BY sequence",
        [board.board],
      );
      assert.equal(rows.rowCount, total);
      assert.deepEqual(
        rows.rows.map((row) => Number(row.sequence)),
        Array.from({ length: total }, (_, index) => index + 1),
      );
      assert.deepEqual(
        notifications.map((notification) => notification.updateId),
        rows.rows.map((row) => row.update_id),
      );
      const boardRow = await pool.query(
        "SELECT last_sequence FROM boards WHERE id = $1",
        [board.board],
      );
      assert.equal(Number(boardRow.rows[0].last_sequence), total);

      const sharedRows = rows.rows.filter((row) => row.update_id === sharedUpdateId);
      assert.equal(sharedRows.length, 1);
      assert.equal(Buffer.from(sharedRows[0].payload).toString(), "shared-duplicate-payload");
      assert.deepEqual(
        results.flatMap((result) => result.duplicates),
        [sharedUpdateId],
      );

      for (const result of results) {
        const ownIds = result.committed
          .map((entry) => entry.updateId)
          .filter((updateId) => updateId.startsWith(`w${result.worker}-u`));
        const expected = Array.from(
          { length: count },
          (_, index) => `w${result.worker}-u${String(index).padStart(3, "0")}`,
        );
        assert.deepEqual(ownIds, expected);
        const ownSequences = result.committed
          .filter((entry) => entry.updateId.startsWith(`w${result.worker}-u`))
          .map((entry) => entry.sequence);
        assert.deepEqual(
          ownSequences,
          [...ownSequences].sort((left, right) => left - right),
        );
      }
    } finally {
      await listener.end();
    }
  });
});
