import { randomUUID } from "node:crypto";
import { aiApplyResultSchema, aiMarkerSchema, aiProposalSchema } from "@mirro/contracts";
import { aiMarkerKey, applyProposal, revertProposalInDoc } from "./apply.mjs";

function canEdit(role) {
  return role === "owner" || role === "editor";
}

export async function getBoardRole(pool, boardId, userId) {
  const result = await pool.query(
    "SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2",
    [boardId, userId],
  );
  return result.rows[0]?.role ?? null;
}

function toIso(value) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export async function createSucceededJob(
  pool,
  { jobId = randomUUID(), boardId, requestedBy, kind, proposal, completedAt = new Date() },
) {
  const parsed = aiProposalSchema.parse(proposal);
  const result = await pool.query(
    `INSERT INTO ai_jobs
       (id, board_id, requested_by, kind, status, progress, stage, input, proposal,
        apply_state, completed_at)
     VALUES ($1, $2, $3, $4, 'succeeded', 100, 'ready to apply', '{}'::jsonb, $5::jsonb,
             'pending', $6)
     RETURNING id`,
    [jobId, boardId, requestedBy, kind, JSON.stringify(parsed), completedAt],
  );
  return result.rows[0].id;
}

export async function claimJob(pool, { jobId, userId }) {
  const jobResult = await pool.query(
    "SELECT board_id, requested_by, status FROM ai_jobs WHERE id = $1",
    [jobId],
  );
  const job = jobResult.rows[0];
  if (!job) {
    return { ok: false, status: 404 };
  }
  const role = await getBoardRole(pool, job.board_id, userId);
  if (job.requested_by !== userId || !canEdit(role)) {
    return { ok: false, status: 403 };
  }

  const claimed = await pool.query(
    `UPDATE ai_jobs SET apply_state = 'claimed', claim_token = gen_random_uuid(),
            claim_expires_at = now() + interval '10 seconds', updated_at = now()
     WHERE id = $1 AND requested_by = $2 AND status = 'succeeded'
       AND (apply_state = 'pending'
            OR (apply_state = 'claimed' AND claim_expires_at < now()))
     RETURNING claim_token, claim_expires_at AS lease_expires_at, proposal`,
    [jobId, userId],
  );
  if (claimed.rowCount === 0) {
    return { ok: false, status: 409 };
  }
  const row = claimed.rows[0];
  return {
    ok: true,
    claim: {
      proposal: row.proposal,
      claim_token: row.claim_token,
      lease_expires_at: toIso(row.lease_expires_at),
    },
  };
}

export async function reportApplied(pool, { jobId, claimToken }) {
  const updated = await pool.query(
    `UPDATE ai_jobs SET apply_state = 'applied', applied_via = 'client',
            applied_at = now(), updated_at = now()
     WHERE id = $1 AND claim_token = $2 AND apply_state = 'claimed'
       AND status = 'succeeded' AND claim_expires_at > now()
     RETURNING id`,
    [jobId, claimToken],
  );
  if (updated.rowCount === 1) {
    return { ok: true, already_applied: false };
  }
  const current = await pool.query(
    "SELECT apply_state, status FROM ai_jobs WHERE id = $1",
    [jobId],
  );
  const row = current.rows[0];
  if (!row) {
    return { ok: false, status: 404 };
  }
  if (row.apply_state === "applied" || row.apply_state === "reverted") {
    return { ok: true, already_applied: true };
  }
  return { ok: false, status: 409 };
}

export async function sweepFallbackJobs(pool) {
  const result = await pool.query(
    `UPDATE ai_jobs SET apply_state = 'server_applying', updated_at = now(), claim_token = NULL
     WHERE status = 'succeeded' AND (
       (apply_state = 'pending' AND completed_at < now() - interval '8 seconds')
       OR (apply_state = 'claimed' AND claim_expires_at < now())
       OR (apply_state = 'server_applying' AND updated_at < now() - interval '30 seconds')
     )
     RETURNING *`,
  );
  return result.rows;
}

export async function applyFallback(pool, jobId, { transactLiveDoc }) {
  const jobResult = await pool.query(
    `SELECT id, board_id, requested_by, proposal, apply_state, status
     FROM ai_jobs WHERE id = $1`,
    [jobId],
  );
  const job = jobResult.rows[0];
  if (!job) {
    return { status: "not_found", appliedNow: false, markerPresent: false };
  }
  if (job.apply_state !== "server_applying") {
    return {
      status: job.apply_state,
      appliedNow: false,
      markerPresent: false,
    };
  }

  const role = await getBoardRole(pool, job.board_id, job.requested_by);
  if (!canEdit(role)) {
    const skipped = await pool.query(
      `UPDATE ai_jobs SET apply_state = 'skipped', claim_token = NULL, updated_at = now()
       WHERE id = $1 AND apply_state = 'server_applying'
       RETURNING apply_state`,
      [jobId],
    );
    if (skipped.rowCount === 0) {
      const current = await pool.query("SELECT apply_state FROM ai_jobs WHERE id = $1", [jobId]);
      return {
        status: current.rows[0]?.apply_state ?? "unknown",
        appliedNow: false,
        markerPresent: false,
      };
    }
    return { status: "skipped", appliedNow: false, markerPresent: false };
  }

  const proposal = aiProposalSchema.parse(job.proposal);
  const outcome = await transactLiveDoc((doc) => {
    const existingMarker = doc.getMap("boardMeta").get(aiMarkerKey(jobId));
    if (existingMarker !== undefined) {
      const marker = aiMarkerSchema.parse(existingMarker);
      return {
        markerPresent: true,
        marker,
        applied: 0,
        skipped: 0,
        appliedNow: false,
      };
    }
    const applied = applyProposal(doc, jobId, proposal, {
      via: "server",
      origin: { kind: "ai-gateway", jobId },
    });
    const markerPresent = !applied.noop && doc.getMap("boardMeta").has(aiMarkerKey(jobId));
    if (!markerPresent) {
      return {
        markerPresent: false,
        marker: null,
        applied: applied.applied,
        skipped: applied.skipped,
        appliedNow: false,
      };
    }
    return {
      markerPresent: true,
      marker: { via: "server" },
      applied: applied.applied,
      skipped: applied.skipped,
      appliedNow: true,
    };
  });

  const appliedResult = aiApplyResultSchema.parse({
    applied: outcome.applied,
    skipped: outcome.skipped,
  });
  if (!outcome.markerPresent) {
    const skipped = await pool.query(
      `UPDATE ai_jobs SET apply_state = 'skipped', claim_token = NULL, updated_at = now(),
              result = $2::jsonb
       WHERE id = $1 AND apply_state = 'server_applying'
       RETURNING id`,
      [jobId, JSON.stringify(appliedResult)],
    );
    if (skipped.rowCount === 0) {
      const current = await pool.query("SELECT apply_state FROM ai_jobs WHERE id = $1", [jobId]);
      return {
        status: current.rows[0]?.apply_state ?? "unknown",
        appliedNow: false,
        markerPresent: false,
      };
    }
    return {
      status: "skipped",
      appliedNow: false,
      markerPresent: false,
      applied: outcome.applied,
      skipped: outcome.skipped,
    };
  }

  const appliedVia = outcome.marker.via;
  const updated = await pool.query(
    `UPDATE ai_jobs SET apply_state = 'applied', applied_via = $2, applied_at = now(),
            updated_at = now(), result = $3::jsonb
     WHERE id = $1 AND apply_state = 'server_applying'
     RETURNING id`,
    [jobId, appliedVia, JSON.stringify(appliedResult)],
  );
  if (updated.rowCount === 0) {
    const current = await pool.query("SELECT apply_state FROM ai_jobs WHERE id = $1", [jobId]);
    return {
      status: current.rows[0]?.apply_state ?? "unknown",
      appliedNow: false,
      markerPresent: true,
    };
  }
  return {
    status: "applied",
    applied_via: appliedVia,
    appliedNow: outcome.appliedNow,
    markerPresent: true,
    applied: outcome.applied,
    skipped: outcome.skipped,
  };
}

export async function revertJob(pool, { jobId, actorUserId, transactLiveDoc, now = Date.now() }) {
  const jobResult = await pool.query(
    "SELECT id, board_id, requested_by, proposal, apply_state FROM ai_jobs WHERE id = $1",
    [jobId],
  );
  const job = jobResult.rows[0];
  if (!job) {
    return { ok: false, status: 404 };
  }
  const role = await getBoardRole(pool, job.board_id, actorUserId);
  if (!canEdit(role) || (actorUserId !== job.requested_by && role !== "owner")) {
    return { ok: false, status: 403 };
  }
  if (job.apply_state === "reverted") {
    return { ok: true, apply_state: "reverted", noop: true };
  }
  if (job.apply_state !== "applied") {
    return { ok: false, status: 409 };
  }

  const proposal = aiProposalSchema.parse(job.proposal);
  const outcome = await transactLiveDoc((doc) =>
    revertProposalInDoc(doc, jobId, proposal, {
      origin: { kind: "ai-revert", jobId, actorUserId },
      now,
    }),
  );

  const updated = await pool.query(
    `UPDATE ai_jobs SET apply_state = 'reverted', updated_at = now()
     WHERE id = $1 AND apply_state = 'applied'
     RETURNING id`,
    [jobId],
  );
  if (updated.rowCount === 0) {
    const current = await pool.query("SELECT apply_state FROM ai_jobs WHERE id = $1", [jobId]);
    if (current.rows[0]?.apply_state === "reverted") {
      return { ok: true, apply_state: "reverted", noop: true };
    }
    return { ok: false, status: 409 };
  }

  await pool.query(
    `INSERT INTO audit_log (board_id, actor_id, action, payload)
     VALUES ($1, $2, 'ai_revert', $3::jsonb)`,
    [
      job.board_id,
      actorUserId,
      JSON.stringify({
        job_id: jobId,
        tombstoned_ids: outcome.tombstonedIds,
        restored_patch_ids: outcome.restoredPatchIds,
      }),
    ],
  );

  return {
    ok: true,
    apply_state: "reverted",
    noop: false,
    tombstonedIds: outcome.tombstonedIds,
    restoredPatchIds: outcome.restoredPatchIds,
  };
}
