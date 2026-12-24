import { gunzipSync } from "node:zlib";
import type { Pool } from "pg";
import * as Y from "yjs";

export async function loadBoardDocument(pool: Pool, boardId: string): Promise<Y.Doc> {
  const document = new Y.Doc();
  const snapshot = await pool.query(
    `SELECT state, encoding, covered_sequence
     FROM board_snapshots
     WHERE board_id = $1
     ORDER BY covered_sequence DESC, created_at DESC
     LIMIT 1`,
    [boardId],
  );

  let coveredSequence = 0n;
  if (snapshot.rowCount === 1) {
    const row = snapshot.rows[0] as {
      state: Buffer;
      encoding: "raw" | "gzip";
      covered_sequence: string;
    };
    coveredSequence = BigInt(row.covered_sequence);
    const state = row.encoding === "gzip" ? gunzipSync(row.state) : row.state;
    Y.applyUpdate(document, new Uint8Array(state));
  }

  const updates = await pool.query(
    `SELECT payload
     FROM board_updates
     WHERE board_id = $1 AND sequence > $2
     ORDER BY sequence ASC`,
    [boardId, coveredSequence.toString()],
  );
  for (const row of updates.rows as Array<{ payload: Buffer }>) {
    Y.applyUpdate(document, new Uint8Array(row.payload));
  }

  return document;
}
