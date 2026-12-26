import { gunzipSync } from "node:zlib";
import type { Pool } from "pg";
import * as Y from "yjs";
import { safeRead, type BoardObject } from "@mirro/board-schema";
import {
  assistRequestSchema,
  clusterRequestSchema,
  diagramRequestSchema,
  summaryRequestSchema,
} from "@mirro/contracts";
import type { BackendConfig } from "../../config.js";
import {
  buildAssistProposal,
  buildClusterProposal,
  buildDiagramProposal,
  buildSummaryProposal,
} from "./layout.js";
import type { AiProvider } from "./provider.js";

async function loadObjectsReadOnly(pool: Pool, boardId: string): Promise<BoardObject[]> {
  const doc = new Y.Doc();
  const snap = await pool.query(
    `SELECT state, encoding, covered_sequence
     FROM board_snapshots
     WHERE board_id = $1
     ORDER BY covered_sequence DESC, created_at DESC
     LIMIT 1`,
    [boardId],
  );
  let covered = 0n;
  if (snap.rowCount === 1) {
    const row = snap.rows[0] as { state: Buffer; encoding: "raw" | "gzip"; covered_sequence: string };
    covered = BigInt(row.covered_sequence);
    const raw = row.encoding === "gzip" ? gunzipSync(row.state) : row.state;
    Y.applyUpdate(doc, new Uint8Array(raw));
  }
  const updates = await pool.query(
    `SELECT payload FROM board_updates WHERE board_id = $1 AND sequence > $2 ORDER BY sequence ASC`,
    [boardId, covered.toString()],
  );
  for (const row of updates.rows as Array<{ payload: Buffer }>) {
    Y.applyUpdate(doc, new Uint8Array(row.payload));
  }

  const items: unknown[] = [];
  doc.getMap("objects").forEach((val) => {
    if (val instanceof Y.Map) {
      items.push(val.toJSON());
    }
  });
  return safeRead(items, { includeDeleted: false });
}

export async function processNextAiJob(
  workerPool: Pool,
  provider: AiProvider,
  config: Pick<BackendConfig, "aiJobTimeoutMs">,
): Promise<boolean> {
  const client = await workerPool.connect();
  let job: {
    id: string;
    board_id: string;
    kind: "cluster" | "diagram" | "summary" | "critique";
    input: unknown;
  } | null = null;

  try {
    await client.query("BEGIN");
    const res = await client.query(
      `SELECT id, board_id, kind, input
       FROM ai_jobs
       WHERE status = 'queued'
       ORDER BY created_at ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1`,
    );
    if (res.rowCount === 1) {
      job = res.rows[0];
      await client.query(
        `UPDATE ai_jobs
         SET status = 'running', stage = 'preparing', progress = 10, updated_at = now()
         WHERE id = $1`,
        [job!.id],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  if (!job) {
    return false;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("JOB_TIMEOUT")), config.aiJobTimeoutMs);

  try {
    const objects = await loadObjectsReadOnly(workerPool, job.board_id);

    await workerPool.query(
      "UPDATE ai_jobs SET stage = 'generating', progress = 40, updated_at = now() WHERE id = $1",
      [job.id],
    );

    let proposal: unknown;
    if (job.kind === "cluster") {
      const input = clusterRequestSchema.parse(job.input);
      const idSet = new Set(input.object_ids);
      const selected = objects.filter((o) => idSet.has(o.id));
      const out = await provider.cluster(selected, controller.signal);
      proposal = buildClusterProposal(job.id, selected, out);
    } else if (job.kind === "diagram") {
      const input = diagramRequestSchema.parse(job.input);
      const out = await provider.diagram(input.prompt, controller.signal);
      proposal = buildDiagramProposal(job.id, objects, out, input.anchor);
    } else if (job.kind === "critique") {
      const input = assistRequestSchema.parse(job.input);
      const out = await provider.assist(input.instruction, objects, input.selected_ids, controller.signal);
      proposal = buildAssistProposal(job.id, objects, out);
    } else {
      summaryRequestSchema.parse(job.input);
      const out = await provider.summary(objects, controller.signal);
      proposal = buildSummaryProposal(job.id, objects, out);
    }

    await workerPool.query(
      `UPDATE ai_jobs
       SET status = 'succeeded',
           progress = 100,
           stage = 'ready',
           apply_state = 'pending',
           proposal = $2::jsonb,
           updated_at = now()
       WHERE id = $1 AND status = 'running'`,
      [job.id, JSON.stringify(proposal)],
    );
  } catch (error) {
    const timedOut = controller.signal.aborted;
    const code = timedOut ? "JOB_TIMEOUT" : "PROVIDER_ERROR";
    const message = error instanceof Error ? error.message.slice(0, 200) : "AI job failed";
    await workerPool.query(
      `UPDATE ai_jobs
       SET status = 'failed',
           stage = 'failed',
           error_code = $2,
           error_message = $3,
           updated_at = now()
       WHERE id = $1 AND status = 'running'`,
      [job.id, code, message],
    );
  } finally {
    clearTimeout(timer);
  }

  return true;
}
