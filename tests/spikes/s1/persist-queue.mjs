export const BOARD_UPDATES_CHANNEL = "mirro_board_updates";

/**
 * Spike implementation of the O3 per-board persist batch.
 *
 * Locks the board row before reading existing update IDs so concurrent batches
 * for the same board (including from other processes) serialize across the
 * whole dedupe + sequence allocation + insert transaction.
 */
export async function commitBatch(pool, boardId, entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("commitBatch requires at least one entry");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const board = await client.query(
      "SELECT last_sequence FROM boards WHERE id = $1 FOR UPDATE",
      [boardId],
    );
    if (board.rowCount !== 1) {
      throw new Error(`Board not found: ${boardId}`);
    }

    const updateIds = entries.map((entry) => entry.updateId);
    const existing = await client.query(
      "SELECT update_id FROM board_updates WHERE board_id = $1 AND update_id = ANY($2::text[])",
      [boardId, updateIds],
    );
    const seen = new Set(existing.rows.map((row) => row.update_id));
    const remaining = [];
    const duplicates = [];
    for (const entry of entries) {
      if (seen.has(entry.updateId)) {
        duplicates.push(entry.updateId);
        continue;
      }
      seen.add(entry.updateId);
      remaining.push(entry);
    }

    const committed = [];
    if (remaining.length > 0) {
      const updated = await client.query(
        `UPDATE boards
         SET last_sequence = last_sequence + $2, updated_at = now()
         WHERE id = $1
         RETURNING last_sequence`,
        [boardId, remaining.length],
      );
      const lastSequence = Number(updated.rows[0].last_sequence);
      const firstSequence = lastSequence - remaining.length + 1;

      const values = [];
      const params = [];
      remaining.forEach((entry, index) => {
        const base = index * 6;
        values.push(
          `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6})`,
        );
        params.push(
          boardId,
          entry.updateId,
          firstSequence + index,
          Buffer.from(entry.payload),
          entry.origin ?? "user",
          entry.actorId ?? null,
        );
      });
      await client.query(
        `INSERT INTO board_updates (board_id, update_id, sequence, payload, origin, actor_id)
         VALUES ${values.join(", ")}`,
        params,
      );
      // Test instrumentation only (production publishes to Redis after COMMIT).
      // One awaited pg_notify per row in sequence order guarantees the order
      // in which PostgreSQL queues the notifications for this transaction.
      for (let index = 0; index < remaining.length; index += 1) {
        const sequence = firstSequence + index;
        await client.query("SELECT pg_notify($1, $2)", [
          BOARD_UPDATES_CHANNEL,
          JSON.stringify({
            boardId,
            sequence,
            updateId: remaining[index].updateId,
          }),
        ]);
        committed.push({ updateId: remaining[index].updateId, sequence });
      }
    }

    await client.query("COMMIT");
    return { committed, duplicates };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Connection may already be closed.
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * In-process per-board FIFO queue with one in-flight batch at a time.
 */
export class BoardPersistQueue {
  constructor({ pool, boardId, maxBatchSize = 3, onCommitted = () => {} }) {
    if (!pool) throw new Error("pool is required");
    if (!boardId) throw new Error("boardId is required");
    this.pool = pool;
    this.boardId = boardId;
    this.maxBatchSize = Math.max(1, maxBatchSize);
    this.onCommitted = onCommitted;
    this.pending = [];
    this.flushPromise = null;
  }

  enqueue(entry) {
    this.pending.push(entry);
    this.schedule();
    return entry;
  }

  schedule() {
    if (this.flushPromise) {
      return this.flushPromise;
    }
    this.flushPromise = this.drain().finally(() => {
      this.flushPromise = null;
      if (this.pending.length > 0) {
        this.schedule();
      }
    });
    return this.flushPromise;
  }

  async drain() {
    await Promise.resolve();
    while (this.pending.length > 0) {
      const batch = this.pending.splice(0, this.maxBatchSize);
      const result = await commitBatch(this.pool, this.boardId, batch);
      this.onCommitted(result);
    }
  }

  async flush() {
    while (this.flushPromise || this.pending.length > 0) {
      if (!this.flushPromise) {
        this.schedule();
      }
      await this.flushPromise;
    }
  }
}
