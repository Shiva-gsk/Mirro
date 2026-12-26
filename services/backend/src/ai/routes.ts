import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import {
  aiProposalSchema,
  assistRequestSchema,
  clusterRequestSchema,
  diagramRequestSchema,
  summaryRequestSchema,
  uuidSchema,
} from "@mirro/contracts";
import { z } from "zod";
import { HttpError } from "../api/errors.js";
import { authenticateRequest, requireBoardRole } from "../auth/tokens.js";
import type { BackendConfig } from "../config.js";
import type { MutationGateway } from "../gateway/mutation-gateway.js";
import { revertProposalInDoc } from "./apply.js";

const appliedBodySchema = z.strictObject({
  claim_token: z.string().min(1).max(256),
});

function parseUuid(raw: unknown, label: string): string {
  const parsed = uuidSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(400, "BAD_REQUEST", `Invalid ${label}`);
  }
  return parsed.data;
}

export function registerAiRoutes(
  app: FastifyInstance,
  options: { pool: Pool; config: BackendConfig; gateway: MutationGateway },
): void {
  const { pool, gateway } = options;

  async function enqueueAiJob(
    request: FastifyRequest,
    reply: FastifyReply,
    kind: "cluster" | "diagram" | "summary" | "critique",
    input: unknown,
  ) {
    const boardId = parseUuid((request.params as { boardId?: unknown }).boardId, "board ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId, ["owner", "editor"]);

    const idemHeader = request.headers["idempotency-key"];
    let idempotencyKey: string | null = null;
    if (typeof idemHeader === "string" && idemHeader.length > 0) {
      const parsedKey = uuidSchema.safeParse(idemHeader);
      if (!parsedKey.success) {
        throw new HttpError(400, "BAD_REQUEST", "Invalid Idempotency-Key");
      }
      idempotencyKey = parsedKey.data;
    }

    if (idempotencyKey) {
      const existing = await pool.query(
        `SELECT id, status, progress
         FROM ai_jobs
         WHERE board_id = $1 AND requested_by = $2 AND idempotency_key = $3`,
        [boardId, principal.user.id, idempotencyKey],
      );
      if (existing.rowCount === 1) {
        const row = existing.rows[0];
        return reply.code(200).send({
          job_id: row.id,
          status: row.status,
          progress: row.progress,
        });
      }
    }

    const res = await pool.query(
      `INSERT INTO ai_jobs (board_id, requested_by, kind, input, idempotency_key)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       RETURNING id, status, progress`,
      [boardId, principal.user.id, kind, JSON.stringify(input), idempotencyKey],
    );
    const job = res.rows[0];
    return reply.code(202).send({
      job_id: job.id,
      status: job.status,
      progress: job.progress,
    });
  }

  app.post("/api/boards/:boardId/ai/cluster", async (request, reply) => {
    const parsed = clusterRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid cluster request");
    }
    return enqueueAiJob(request, reply, "cluster", parsed.data);
  });

  app.post("/api/boards/:boardId/ai/diagram", async (request, reply) => {
    const parsed = diagramRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid diagram request");
    }
    return enqueueAiJob(request, reply, "diagram", parsed.data);
  });

  app.post("/api/boards/:boardId/ai/summary", async (request, reply) => {
    const parsed = summaryRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid summary request");
    }
    return enqueueAiJob(request, reply, "summary", parsed.data);
  });

  app.post("/api/boards/:boardId/ai/assist", async (request, reply) => {
    const parsed = assistRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid assist request");
    }
    return enqueueAiJob(request, reply, "critique", parsed.data);
  });

  app.get("/api/ai/jobs/:jobId", async (request, reply) => {
    const jobId = parseUuid((request.params as { jobId?: unknown }).jobId, "job ID");
    const principal = await authenticateRequest(pool, request);

    const res = await pool.query("SELECT * FROM ai_jobs WHERE id = $1", [jobId]);
    if (res.rowCount !== 1) {
      throw new HttpError(404, "NOT_FOUND", "AI job not found");
    }
    const job = res.rows[0];
    await requireBoardRole(pool, principal, job.board_id);

    const includeProposal =
      job.requested_by === principal.user.id &&
      (job.apply_state === "pending" || job.apply_state === "claimed") &&
      job.proposal != null;

    return reply.code(200).send({
      job_id: job.id,
      kind: job.kind,
      status: job.status,
      progress: job.progress,
      stage: job.stage,
      apply_state: job.apply_state,
      ...(includeProposal ? { proposal: job.proposal } : {}),
      ...(job.result ? { result: job.result } : {}),
      ...(job.error_code
        ? { error: { code: job.error_code, message: job.error_message ?? "AI job failed" } }
        : {}),
    });
  });

  app.post("/api/ai/jobs/:jobId/cancel", async (request, reply) => {
    const jobId = parseUuid((request.params as { jobId?: unknown }).jobId, "job ID");
    const principal = await authenticateRequest(pool, request);
    const res = await pool.query("SELECT board_id FROM ai_jobs WHERE id = $1", [jobId]);
    if (res.rowCount !== 1) {
      throw new HttpError(404, "NOT_FOUND", "AI job not found");
    }
    await requireBoardRole(pool, principal, res.rows[0].board_id, ["owner", "editor"]);
    await pool.query(
      `UPDATE ai_jobs
       SET status = 'cancelled', stage = 'cancelled', updated_at = now()
       WHERE id = $1 AND status IN ('queued', 'running')`,
      [jobId],
    );
    return reply.code(200).send({ job_id: jobId, status: "cancelled" });
  });

  app.post("/api/ai/jobs/:jobId/claim", async (request, reply) => {
    const jobId = parseUuid((request.params as { jobId?: unknown }).jobId, "job ID");
    const principal = await authenticateRequest(pool, request);

    const jobRes = await pool.query("SELECT * FROM ai_jobs WHERE id = $1", [jobId]);
    if (jobRes.rowCount !== 1) {
      throw new HttpError(404, "NOT_FOUND", "AI job not found");
    }
    const job = jobRes.rows[0];
    await requireBoardRole(pool, principal, job.board_id, ["owner", "editor"]);
    if (job.requested_by !== principal.user.id) {
      throw new HttpError(403, "FORBIDDEN", "Only the requester can claim this job");
    }

    const claimToken = randomUUID();
    const updated = await pool.query(
      `UPDATE ai_jobs
       SET apply_state = 'claimed',
           claim_token = $2,
           claim_expires_at = now() + interval '10 seconds',
           updated_at = now()
       WHERE id = $1
         AND status = 'succeeded'
         AND (apply_state = 'pending' OR (apply_state = 'claimed' AND claim_expires_at <= now()))
       RETURNING proposal, claim_expires_at AS lease_expires_at`,
      [jobId, claimToken],
    );
    if (updated.rowCount !== 1) {
      throw new HttpError(409, "CONFLICT", "AI job is already claimed or applied");
    }
    const row = updated.rows[0];
    return reply.code(200).send({
      proposal: row.proposal,
      claim_token: claimToken,
      lease_expires_at: row.lease_expires_at.toISOString(),
    });
  });

  app.post("/api/ai/jobs/:jobId/applied", async (request, reply) => {
    const jobId = parseUuid((request.params as { jobId?: unknown }).jobId, "job ID");
    const principal = await authenticateRequest(pool, request);
    const parsed = appliedBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid applied payload");
    }

    const jobRes = await pool.query("SELECT * FROM ai_jobs WHERE id = $1", [jobId]);
    if (jobRes.rowCount !== 1) {
      throw new HttpError(404, "NOT_FOUND", "AI job not found");
    }
    const job = jobRes.rows[0];
    await requireBoardRole(pool, principal, job.board_id, ["owner", "editor"]);
    if (job.requested_by !== principal.user.id) {
      throw new HttpError(403, "FORBIDDEN", "Only the requester can mark this job applied");
    }
    if (job.apply_state === "applied" && job.applied_via === "server") {
      return reply.code(200).send({ already_applied: true });
    }

    const updated = await pool.query(
      `UPDATE ai_jobs
       SET apply_state = 'applied',
           applied_via = 'client',
           applied_at = now(),
           updated_at = now()
       WHERE id = $1
         AND apply_state = 'claimed'
         AND claim_token = $2
         AND claim_expires_at > now()
       RETURNING id`,
      [jobId, parsed.data.claim_token],
    );
    if (updated.rowCount !== 1) {
      throw new HttpError(409, "CONFLICT", "Invalid or expired claim token");
    }
    return reply.code(200).send({});
  });

  app.post("/api/ai/jobs/:jobId/revert", async (request, reply) => {
    const jobId = parseUuid((request.params as { jobId?: unknown }).jobId, "job ID");
    const principal = await authenticateRequest(pool, request);

    const jobRes = await pool.query("SELECT * FROM ai_jobs WHERE id = $1", [jobId]);
    if (jobRes.rowCount !== 1) {
      throw new HttpError(404, "NOT_FOUND", "AI job not found");
    }
    const job = jobRes.rows[0];
    const role = await requireBoardRole(pool, principal, job.board_id, ["owner", "editor"]);
    if (job.requested_by !== principal.user.id && role !== "owner") {
      throw new HttpError(403, "FORBIDDEN", "Insufficient permissions to revert AI job");
    }
    if (job.apply_state === "reverted") {
      return reply.code(200).send({ job_id: jobId, apply_state: "reverted" });
    }
    if (job.apply_state !== "applied" || !job.proposal) {
      throw new HttpError(409, "CONFLICT", "AI job is not in an applied state");
    }

    const proposal = aiProposalSchema.parse(job.proposal);
    await gateway.applyDocTransaction({
      boardId: job.board_id,
      origin: "ai",
      actorId: principal.user.id,
      requestId: `ai-revert:${jobId}`,
      mutate(doc) {
        return revertProposalInDoc(doc, jobId, proposal);
      },
    });

    await pool.query(
      `UPDATE ai_jobs
       SET apply_state = 'reverted', updated_at = now()
       WHERE id = $1 AND apply_state = 'applied'`,
      [jobId],
    );
    await pool.query(
      `INSERT INTO audit_log (board_id, actor_id, action, payload)
       VALUES ($1, $2, 'ai_revert', $3::jsonb)`,
      [job.board_id, principal.user.id, JSON.stringify({ job_id: jobId })],
    );
    return reply.code(200).send({ job_id: jobId, apply_state: "reverted" });
  });
}
