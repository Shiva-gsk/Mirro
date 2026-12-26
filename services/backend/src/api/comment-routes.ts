import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { objectIdSchema } from "@mirro/board-schema";
import {
  createCommentRequestSchema,
  patchCommentRequestSchema,
  uuidSchema,
} from "@mirro/contracts";
import { authenticateRequest, requireBoardRole } from "../auth/tokens.js";
import { HttpError } from "./errors.js";

function parseUuid(raw: unknown, label: string): string {
  const parsed = uuidSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(400, "BAD_REQUEST", `Invalid ${label}`);
  }
  return parsed.data;
}

export function registerCommentRoutes(
  app: FastifyInstance,
  options: { pool: Pool },
): void {
  const { pool } = options;

  app.get("/api/boards/:boardId/comments", async (request, reply) => {
    const boardId = parseUuid((request.params as { boardId?: unknown }).boardId, "board ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId);

    const query = request.query as { object_id?: unknown };
    let objectId: string | undefined;
    if (typeof query.object_id === "string" && query.object_id.length > 0) {
      const parsedObj = objectIdSchema.safeParse(query.object_id);
      if (!parsedObj.success) {
        throw new HttpError(400, "BAD_REQUEST", "Invalid object_id");
      }
      objectId = parsedObj.data;
    }

    const res = objectId
      ? await pool.query(
          `SELECT c.*, u.display_name AS author_name
           FROM comments c
           JOIN users u ON u.id = c.author_id
           WHERE c.board_id = $1 AND c.object_id = $2
           ORDER BY c.created_at ASC`,
          [boardId, objectId],
        )
      : await pool.query(
          `SELECT c.*, u.display_name AS author_name
           FROM comments c
           JOIN users u ON u.id = c.author_id
           WHERE c.board_id = $1
           ORDER BY c.created_at ASC`,
          [boardId],
        );

    return reply.code(200).send({ comments: res.rows });
  });

  app.post("/api/boards/:boardId/comments", async (request, reply) => {
    const boardId = parseUuid((request.params as { boardId?: unknown }).boardId, "board ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId, ["owner", "editor", "commenter"]);

    const parsed = createCommentRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid comment payload");
    }

    const { object_id, parent_comment_id, body, mentioned_user_ids } = parsed.data;
    const uniqueMentions = Array.from(new Set(mentioned_user_ids));

    if (uniqueMentions.length > 0) {
      const membersRes = await pool.query(
        "SELECT user_id FROM board_members WHERE board_id = $1 AND user_id = ANY($2::uuid[])",
        [boardId, uniqueMentions],
      );
      if (membersRes.rowCount !== uniqueMentions.length) {
        throw new HttpError(400, "BAD_REQUEST", "Mentioned users must be board members");
      }
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const commentRes = await client.query(
        `INSERT INTO comments (board_id, object_id, parent_comment_id, author_id, body)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [
          boardId,
          object_id ?? null,
          parent_comment_id ?? null,
          principal.user.id,
          body,
        ],
      );
      const comment = commentRes.rows[0] as { id: string };

      for (const targetUserId of uniqueMentions) {
        await client.query(
          `INSERT INTO notifications (user_id, type, resource_type, resource_id, payload)
           VALUES ($1, 'mention', 'comment', $2, $3::jsonb)
           ON CONFLICT (user_id, type, resource_type, resource_id) DO NOTHING`,
          [targetUserId, comment.id, JSON.stringify({ board_id: boardId })],
        );
      }

      await client.query("COMMIT");
      return reply.code(201).send({ comment });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  app.patch("/api/boards/:boardId/comments/:id", async (request, reply) => {
    const params = request.params as { boardId?: unknown; id?: unknown };
    const boardId = parseUuid(params.boardId, "board ID");
    const commentId = parseUuid(params.id, "comment ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId, ["owner", "editor", "commenter"]);

    const parsed = patchCommentRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid comment update");
    }

    const existing = await pool.query(
      "SELECT author_id FROM comments WHERE id = $1 AND board_id = $2",
      [commentId, boardId],
    );
    if (existing.rowCount !== 1) {
      throw new HttpError(404, "NOT_FOUND", "Comment not found");
    }
    if (existing.rows[0].author_id !== principal.user.id) {
      throw new HttpError(403, "FORBIDDEN", "Only the author can edit this comment");
    }

    const updated = await pool.query(
      "UPDATE comments SET body = $3, updated_at = now() WHERE id = $1 AND board_id = $2 RETURNING *",
      [commentId, boardId, parsed.data.body],
    );
    return reply.code(200).send({ comment: updated.rows[0] });
  });

  app.post("/api/boards/:boardId/comments/:id/resolve", async (request, reply) => {
    const params = request.params as { boardId?: unknown; id?: unknown };
    const boardId = parseUuid(params.boardId, "board ID");
    const commentId = parseUuid(params.id, "comment ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId, ["owner", "editor", "commenter"]);

    const res = await pool.query(
      "UPDATE comments SET resolved_at = now() WHERE id = $1 AND board_id = $2 RETURNING *",
      [commentId, boardId],
    );
    if (res.rowCount !== 1) {
      throw new HttpError(404, "NOT_FOUND", "Comment not found");
    }
    return reply.code(200).send({ comment: res.rows[0] });
  });

  app.post("/api/boards/:boardId/comments/:id/reopen", async (request, reply) => {
    const params = request.params as { boardId?: unknown; id?: unknown };
    const boardId = parseUuid(params.boardId, "board ID");
    const commentId = parseUuid(params.id, "comment ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId, ["owner", "editor", "commenter"]);

    const res = await pool.query(
      "UPDATE comments SET resolved_at = NULL WHERE id = $1 AND board_id = $2 RETURNING *",
      [commentId, boardId],
    );
    if (res.rowCount !== 1) {
      throw new HttpError(404, "NOT_FOUND", "Comment not found");
    }
    return reply.code(200).send({ comment: res.rows[0] });
  });

  // Notifications
  app.get("/api/notifications", async (request, reply) => {
    const principal = await authenticateRequest(pool, request);
    const unreadOnly = (request.query as { unread?: string }).unread === "true";
    const res = unreadOnly
      ? await pool.query(
          `SELECT * FROM notifications
           WHERE user_id = $1 AND read_at IS NULL
           ORDER BY created_at DESC LIMIT 100`,
          [principal.user.id],
        )
      : await pool.query(
          `SELECT * FROM notifications
           WHERE user_id = $1
           ORDER BY created_at DESC LIMIT 100`,
          [principal.user.id],
        );
    return reply.code(200).send({ notifications: res.rows });
  });

  app.post("/api/notifications/:id/read", async (request, reply) => {
    const notifId = parseUuid((request.params as { id?: unknown }).id, "notification ID");
    const principal = await authenticateRequest(pool, request);
    await pool.query(
      "UPDATE notifications SET read_at = now() WHERE id = $1 AND user_id = $2 AND read_at IS NULL",
      [notifId, principal.user.id],
    );
    return reply.code(204).send();
  });

  app.post("/api/notifications/read-all", async (request, reply) => {
    const principal = await authenticateRequest(pool, request);
    await pool.query(
      "UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL",
      [principal.user.id],
    );
    return reply.code(204).send();
  });
}
