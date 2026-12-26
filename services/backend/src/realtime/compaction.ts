import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Pool } from "pg";
import * as Y from "yjs";
import type { BackendConfig } from "../config.js";

export interface CompactionResult {
  snapshotId: string;
  coveredSequence: string;
  byteLength: number;
  prunedSnapshots: number;
  prunedUpdates: number;
}

export async function compactBoard(
  pool: Pool,
  boardId: string,
  config: Pick<BackendConfig, "snapshotKeep" | "updateTailKeep">,
): Promise<CompactionResult | null> {
  const client = await pool.connect();
  try {
    const boardRes = await client.query(
      "SELECT last_sequence FROM boards WHERE id = $1",
      [boardId],
    );
    if (boardRes.rowCount !== 1) {
      return null;
    }

    const latestSnap = await client.query(
      `SELECT state, encoding, covered_sequence
       FROM board_snapshots
       WHERE board_id = $1
       ORDER BY covered_sequence DESC, created_at DESC
       LIMIT 1`,
      [boardId],
    );

    const doc = new Y.Doc();
    let coveredSequence = 0n;
    if (latestSnap.rowCount === 1) {
      const row = latestSnap.rows[0] as {
        state: Buffer;
        encoding: "raw" | "gzip";
        covered_sequence: string;
      };
      coveredSequence = BigInt(row.covered_sequence);
      const raw = row.encoding === "gzip" ? gunzipSync(row.state) : row.state;
      Y.applyUpdate(doc, new Uint8Array(raw));
    }

    const updatesRes = await client.query(
      `SELECT sequence, payload
       FROM board_updates
       WHERE board_id = $1 AND sequence > $2
       ORDER BY sequence ASC`,
      [boardId, coveredSequence.toString()],
    );

    let maxSeq = coveredSequence;
    for (const row of updatesRes.rows as Array<{ sequence: string; payload: Buffer }>) {
      Y.applyUpdate(doc, new Uint8Array(row.payload));
      const seq = BigInt(row.sequence);
      if (seq > maxSeq) {
        maxSeq = seq;
      }
    }

    if (updatesRes.rowCount === 0 && latestSnap.rowCount === 1) {
      return null;
    }

    const rawState = Y.encodeStateAsUpdate(doc);
    const compressed = gzipSync(rawState);
    const stateHash = createHash("sha256").update(rawState).digest("hex");

    // Verify before persist/prune
    const verifyDoc = new Y.Doc();
    Y.applyUpdate(verifyDoc, new Uint8Array(gunzipSync(compressed)));

    await client.query("BEGIN");
    const insertRes = await client.query(
      `INSERT INTO board_snapshots (board_id, covered_sequence, state, encoding, raw_bytes, state_hash)
       VALUES ($1, $2, $3, 'gzip', $4, $5)
       RETURNING id`,
      [boardId, maxSeq.toString(), compressed, rawState.byteLength, stateHash],
    );
    const snapshotId = insertRes.rows[0].id as string;

    // Prune old snapshots beyond snapshotKeep
    const pruneSnapRes = await client.query(
      `DELETE FROM board_snapshots
       WHERE board_id = $1
         AND id NOT IN (
           SELECT id FROM board_snapshots
           WHERE board_id = $1
           ORDER BY covered_sequence DESC, created_at DESC
           LIMIT $2
         )`,
      [boardId, config.snapshotKeep],
    );

    // Prune old updates beyond maxSeq - updateTailKeep
    const keepThreshold =
      maxSeq > BigInt(config.updateTailKeep) ? maxSeq - BigInt(config.updateTailKeep) : 0n;
    const pruneUpdatesRes = await client.query(
      `DELETE FROM board_updates
       WHERE board_id = $1 AND sequence <= $2`,
      [boardId, keepThreshold.toString()],
    );

    await client.query("COMMIT");
    return {
      snapshotId,
      coveredSequence: maxSeq.toString(),
      byteLength: compressed.byteLength,
      prunedSnapshots: pruneSnapRes.rowCount ?? 0,
      prunedUpdates: pruneUpdatesRes.rowCount ?? 0,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
