import type { Pool } from "pg";
import { aiProposalSchema, type AiApplyResult, type AiMarker } from "@mirro/contracts";
import type { MutationGateway } from "../gateway/mutation-gateway.js";
import { applyProposalToDoc } from "./apply.js";

export async function sweepPendingAiJobs(
  pool: Pool,
  gateway: MutationGateway,
): Promise<number> {
  const candidates = await pool.query(
    `SELECT id, board_id, requested_by, proposal
     FROM ai_jobs
     WHERE status = 'succeeded'
       AND (
         (apply_state = 'pending' AND updated_at <= now() - interval '8 seconds')
         OR (apply_state = 'claimed' AND claim_expires_at <= now())
         OR (apply_state = 'server_applying' AND updated_at <= now() - interval '30 seconds')
       )
     ORDER BY updated_at ASC
     LIMIT 10`,
  );

  let processed = 0;
  for (const job of candidates.rows as Array<{
    id: string;
    board_id: string;
    requested_by: string;
    proposal: unknown;
  }>) {
    const claimed = await pool.query(
      `UPDATE ai_jobs
       SET apply_state = 'server_applying', updated_at = now()
       WHERE id = $1
         AND apply_state IN ('pending', 'claimed', 'server_applying')
       RETURNING id`,
      [job.id],
    );
    if (claimed.rowCount !== 1) {
      continue;
    }

    const roleRes = await pool.query(
      "SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2",
      [job.board_id, job.requested_by],
    );
    const role = roleRes.rowCount === 1 ? (roleRes.rows[0].role as string) : null;
    if (role !== "owner" && role !== "editor") {
      await pool.query(
        `UPDATE ai_jobs SET apply_state = 'skipped', updated_at = now() WHERE id = $1`,
        [job.id],
      );
      processed += 1;
      continue;
    }

    const proposal = aiProposalSchema.parse(job.proposal);
    let outcome: { noop: boolean; result: AiApplyResult; marker: AiMarker | null } = {
      noop: true,
      result: { applied: 0, skipped: 0 },
      marker: null,
    };

    await gateway.applyDocTransaction({
      boardId: job.board_id,
      origin: "ai",
      actorId: job.requested_by,
      requestId: `ai-fallback:${job.id}`,
      mutate(doc) {
        outcome = applyProposalToDoc(doc, job.id, proposal, "server");
        return !outcome.noop;
      },
    });

    if (outcome.noop && !outcome.marker) {
      await pool.query(
        `UPDATE ai_jobs
         SET apply_state = 'skipped', result = $2::jsonb, updated_at = now()
         WHERE id = $1`,
        [job.id, JSON.stringify(outcome.result)],
      );
    } else {
      const via = outcome.marker?.via ?? "server";
      await pool.query(
        `UPDATE ai_jobs
         SET apply_state = 'applied',
             applied_via = $2,
             applied_at = COALESCE(applied_at, now()),
             result = $3::jsonb,
             updated_at = now()
         WHERE id = $1`,
        [job.id, via, JSON.stringify(outcome.result)],
      );
    }
    processed += 1;
  }

  return processed;
}
