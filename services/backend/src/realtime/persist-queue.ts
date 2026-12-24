import type { Pool } from "pg";

export type PersistOrigin = "user" | "ai" | "restore" | "eval" | "repair";

export interface PersistEntry {
  updateId: string;
  payload: Uint8Array;
  origin?: PersistOrigin;
  actorId?: string;
}

export interface CommittedEntry {
  updateId: string;
  sequence: string;
}

export interface CommitResult {
  committed: CommittedEntry[];
  duplicates: string[];
}

export async function commitBatch(
  pool: Pool,
  boardId: string,
  entries: PersistEntry[],
): Promise<CommitResult> {
  if (entries.length === 0) {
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
    const seen = new Set<string>(
      existing.rows.map((row: { update_id: string }) => row.update_id),
    );
    const remaining: PersistEntry[] = [];
    const duplicates: string[] = [];

    for (const entry of entries) {
      if (seen.has(entry.updateId)) {
        duplicates.push(entry.updateId);
        continue;
      }
      seen.add(entry.updateId);
      remaining.push(entry);
    }

    const committed: CommittedEntry[] = [];
    if (remaining.length > 0) {
      const updated = await client.query(
        `UPDATE boards
         SET last_sequence = last_sequence + $2, updated_at = now()
         WHERE id = $1
         RETURNING last_sequence`,
        [boardId, remaining.length],
      );
      const lastSequence = BigInt(updated.rows[0].last_sequence as string);
      const firstSequence = lastSequence - BigInt(remaining.length);
      const firstCommittedSequence = firstSequence + 1n;

      const values: string[] = [];
      const params: Array<string | Buffer | null> = [];
      remaining.forEach((entry, index) => {
        const base = index * 6;
        values.push(
          `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6})`,
        );
        const sequence = firstCommittedSequence + BigInt(index);
        params.push(
          boardId,
          entry.updateId,
          sequence.toString(),
          Buffer.from(entry.payload),
          entry.origin ?? "user",
          entry.actorId ?? null,
        );
        committed.push({ updateId: entry.updateId, sequence: sequence.toString() });
      });

      await client.query(
        `INSERT INTO board_updates (board_id, update_id, sequence, payload, origin, actor_id)
         VALUES ${values.join(", ")}`,
        params,
      );
    }

    await client.query("COMMIT");
    return { committed, duplicates };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // The connection may already be closed after a failure.
    }
    throw error;
  } finally {
    client.release();
  }
}

export interface BoardPersistQueueOptions {
  pool: Pool;
  boardId: string;
  maxBatchSize?: number;
  onCommitted?: (result: CommitResult) => void;
}

export class BoardPersistQueue {
  private readonly pending: Array<{
    entry: PersistEntry;
    resolve?: (result: CommitResult) => void;
    reject?: (error: unknown) => void;
  }> = [];
  private flushPromise: Promise<void> | null = null;
  private readonly maxBatchSize: number;
  private readonly onCommitted: (result: CommitResult) => void;

  constructor(private readonly options: BoardPersistQueueOptions) {
    if (options.maxBatchSize !== undefined && options.maxBatchSize < 1) {
      throw new Error("maxBatchSize must be at least 1");
    }
    this.maxBatchSize = options.maxBatchSize ?? 50;
    this.onCommitted = options.onCommitted ?? (() => undefined);
  }

  enqueue(entry: PersistEntry): PersistEntry {
    this.pending.push({ entry });
    this.schedule();
    return entry;
  }

  enqueueAndWait(entry: PersistEntry): Promise<CommitResult> {
    return new Promise<CommitResult>((resolve, reject) => {
      this.pending.push({ entry, resolve, reject });
      this.schedule();
    });
  }

  schedule(): Promise<void> {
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

  private async commitWithRetry(entries: PersistEntry[]): Promise<CommitResult> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await commitBatch(this.options.pool, this.options.boardId, entries);
      } catch (error) {
        lastError = error;
        if (attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, attempt * 50));
        }
      }
    }
    throw lastError;
  }

  private async drain(): Promise<void> {
    await Promise.resolve();
    while (this.pending.length > 0) {
      const batchItems = this.pending.splice(0, this.maxBatchSize);
      try {
        const result = await this.commitWithRetry(batchItems.map((item) => item.entry));
        this.onCommitted(result);
        for (const item of batchItems) {
          item.resolve?.(result);
        }
      } catch (error) {
        for (const item of batchItems) {
          item.reject?.(error);
        }
        throw error;
      }
    }
  }

  async flush(): Promise<void> {
    while (this.flushPromise || this.pending.length > 0) {
      if (!this.flushPromise) {
        this.schedule();
      }
      await this.flushPromise;
    }
  }
}
