import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import {
  acceptShareLinkRequestSchema,
  boardRoleSchema,
  createBoardRequestSchema,
  createShareLinkRequestSchema,
  createWorkspaceRequestSchema,
  putBoardMemberRequestSchema,
  updateBoardRequestSchema,
  updateWorkspaceRequestSchema,
  uuidSchema,
} from "@mirro/contracts";
import { HttpError } from "../api/errors.js";
import {
  authenticateRequest,
  extractBearerToken,
  generateOpaqueToken,
  hashOpaqueToken,
  invalidateBoardRoleCache,
  requireBoardRole,
} from "../auth/tokens.js";
import type { BackendConfig } from "../config.js";
import type { RealtimeServer } from "../realtime/server.js";

function parseUuid(raw: unknown, label: string): string {
  const parsed = uuidSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(400, "BAD_REQUEST", `Invalid ${label}`);
  }
  return parsed.data;
}

export function registerWorkspaceRoutes(
  app: FastifyInstance,
  options: { pool: Pool; config: BackendConfig; realtime?: RealtimeServer },
): void {
  const { pool, config, realtime } = options;

  app.post("/api/workspaces", async (request, reply) => {
    const principal = await authenticateRequest(pool, request);
    const parsed = createWorkspaceRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid workspace payload");
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const wsRes = await client.query(
        `INSERT INTO workspaces (name, created_by)
         VALUES ($1, $2)
         RETURNING id, name, created_by, created_at`,
        [parsed.data.name, principal.user.id],
      );
      const ws = wsRes.rows[0] as { id: string; name: string; created_by: string; created_at: Date };
      await client.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
        [ws.id, principal.user.id],
      );
      await client.query("COMMIT");
      return reply.code(201).send({
        workspace: {
          ...ws,
          role: "owner",
          created_at: ws.created_at.toISOString(),
        },
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  app.get("/api/workspaces", async (request, reply) => {
    const principal = await authenticateRequest(pool, request);
    const res = await pool.query(
      `SELECT w.id, w.name, w.created_by, w.created_at, wm.role
       FROM workspaces w
       JOIN workspace_members wm ON wm.workspace_id = w.id
       WHERE wm.user_id = $1
       ORDER BY w.created_at DESC`,
      [principal.user.id],
    );
    return reply.code(200).send({
      workspaces: res.rows.map((r) => ({
        ...r,
        created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      })),
    });
  });

  app.get("/api/workspaces/:id", async (request, reply) => {
    const wsId = parseUuid((request.params as { id?: unknown }).id, "workspace ID");
    const principal = await authenticateRequest(pool, request);
    const res = await pool.query(
      `SELECT w.id, w.name, w.created_by, w.created_at, wm.role
       FROM workspaces w
       JOIN workspace_members wm ON wm.workspace_id = w.id
       WHERE w.id = $1 AND wm.user_id = $2`,
      [wsId, principal.user.id],
    );
    if (res.rowCount !== 1) {
      throw new HttpError(404, "NOT_FOUND", "Workspace not found");
    }
    const row = res.rows[0];
    return reply.code(200).send({
      workspace: {
        ...row,
        created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      },
    });
  });

  app.patch("/api/workspaces/:id", async (request, reply) => {
    const wsId = parseUuid((request.params as { id?: unknown }).id, "workspace ID");
    const principal = await authenticateRequest(pool, request);
    const parsed = updateWorkspaceRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid workspace update");
    }
    const member = await pool.query(
      "SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
      [wsId, principal.user.id],
    );
    if (member.rowCount !== 1 || (member.rows[0].role !== "owner" && member.rows[0].role !== "admin")) {
      throw new HttpError(403, "FORBIDDEN", "Insufficient workspace permissions");
    }
    const updated = await pool.query(
      "UPDATE workspaces SET name = $2 WHERE id = $1 RETURNING id, name, created_by, created_at",
      [wsId, parsed.data.name],
    );
    const row = updated.rows[0];
    return reply.code(200).send({
      workspace: {
        ...row,
        created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      },
    });
  });

  app.post("/api/workspaces/:id/boards", async (request, reply) => {
    const wsId = parseUuid((request.params as { id?: unknown }).id, "workspace ID");
    const principal = await authenticateRequest(pool, request);
    const parsed = createBoardRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid board payload");
    }

    const member = await pool.query(
      "SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
      [wsId, principal.user.id],
    );
    if (member.rowCount !== 1) {
      throw new HttpError(403, "FORBIDDEN", "Not a workspace member");
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const boardRes = await client.query(
        `INSERT INTO boards (workspace_id, name, created_by)
         VALUES ($1, $2, $3)
         RETURNING id, workspace_id, name, created_by, created_at, updated_at`,
        [wsId, parsed.data.name, principal.user.id],
      );
      const board = boardRes.rows[0];
      await client.query(
        `INSERT INTO board_members (board_id, user_id, role, added_by)
         VALUES ($1, $2, 'owner', $2)`,
        [board.id, principal.user.id],
      );
      await client.query("COMMIT");
      return reply.code(201).send({
        board: {
          ...board,
          role: "owner",
          created_at: board.created_at.toISOString(),
          updated_at: board.updated_at.toISOString(),
        },
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  app.get("/api/workspaces/:id/boards", async (request, reply) => {
    const wsId = parseUuid((request.params as { id?: unknown }).id, "workspace ID");
    const principal = await authenticateRequest(pool, request);
    const res = await pool.query(
      `SELECT b.id, b.workspace_id, b.name, b.created_by, b.created_at, b.updated_at, bm.role
       FROM boards b
       JOIN board_members bm ON bm.board_id = b.id
       WHERE b.workspace_id = $1 AND bm.user_id = $2
       ORDER BY b.updated_at DESC`,
      [wsId, principal.user.id],
    );
    return reply.code(200).send({
      boards: res.rows.map((r) => ({
        ...r,
        created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        updated_at: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
      })),
    });
  });

  app.get("/api/boards/:boardId", async (request, reply) => {
    const boardId = parseUuid((request.params as { boardId?: unknown }).boardId, "board ID");
    const principal = await authenticateRequest(pool, request);
    const role = await requireBoardRole(pool, principal, boardId);
    const res = await pool.query(
      "SELECT id, workspace_id, name, created_by, created_at, updated_at FROM boards WHERE id = $1",
      [boardId],
    );
    if (res.rowCount !== 1) {
      throw new HttpError(404, "NOT_FOUND", "Board not found");
    }
    const row = res.rows[0];
    return reply.code(200).send({
      board: {
        ...row,
        created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        updated_at: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
      },
      role,
    });
  });

  app.patch("/api/boards/:boardId", async (request, reply) => {
    const boardId = parseUuid((request.params as { boardId?: unknown }).boardId, "board ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId, ["owner", "editor"]);
    const parsed = updateBoardRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid board update");
    }
    const res = await pool.query(
      `UPDATE boards SET name = $2, updated_at = now()
       WHERE id = $1
       RETURNING id, workspace_id, name, created_by, created_at, updated_at`,
      [boardId, parsed.data.name],
    );
    const row = res.rows[0];
    return reply.code(200).send({
      board: {
        ...row,
        created_at: row.created_at.toISOString(),
        updated_at: row.updated_at.toISOString(),
      },
    });
  });

  app.delete("/api/boards/:boardId", async (request, reply) => {
    const boardId = parseUuid((request.params as { boardId?: unknown }).boardId, "board ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId, ["owner"]);
    await pool.query("DELETE FROM boards WHERE id = $1", [boardId]);
    invalidateBoardRoleCache(boardId);
    return reply.code(204).send();
  });

  app.get("/api/boards/:boardId/members", async (request, reply) => {
    const boardId = parseUuid((request.params as { boardId?: unknown }).boardId, "board ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId);
    const res = await pool.query(
      `SELECT u.id AS user_id, u.display_name, u.email, bm.role, bm.added_at
       FROM board_members bm
       JOIN users u ON u.id = bm.user_id
       WHERE bm.board_id = $1
       ORDER BY bm.added_at ASC`,
      [boardId],
    );
    return reply.code(200).send({ members: res.rows });
  });

  app.put("/api/boards/:boardId/members/:userId", async (request, reply) => {
    const params = request.params as { boardId?: unknown; userId?: unknown };
    const boardId = parseUuid(params.boardId, "board ID");
    const targetUserId = parseUuid(params.userId, "user ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId, ["owner"]);
    const parsed = putBoardMemberRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid role");
    }

    await pool.query(
      `INSERT INTO board_members (board_id, user_id, role, added_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (board_id, user_id)
       DO UPDATE SET role = EXCLUDED.role`,
      [boardId, targetUserId, parsed.data.role, principal.user.id],
    );
    invalidateBoardRoleCache(boardId, targetUserId);
    realtime?.closeUserConnections(boardId, targetUserId, 4001, "role-changed");
    return reply.code(200).send({ board_id: boardId, user_id: targetUserId, role: parsed.data.role });
  });

  app.delete("/api/boards/:boardId/members/:userId", async (request, reply) => {
    const params = request.params as { boardId?: unknown; userId?: unknown };
    const boardId = parseUuid(params.boardId, "board ID");
    const targetUserId = parseUuid(params.userId, "user ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId, ["owner"]);
    await pool.query(
      "DELETE FROM board_members WHERE board_id = $1 AND user_id = $2",
      [boardId, targetUserId],
    );
    invalidateBoardRoleCache(boardId, targetUserId);
    realtime?.closeUserConnections(boardId, targetUserId, 4001, "member-removed");
    return reply.code(204).send();
  });

  // Share links
  app.post("/api/boards/:boardId/share-links", async (request, reply) => {
    const boardId = parseUuid((request.params as { boardId?: unknown }).boardId, "board ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId, ["owner"]);
    const parsed = createShareLinkRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid share link payload");
    }

    const rawToken = generateOpaqueToken();
    const tokenHash = hashOpaqueToken(rawToken);
    const expiresInHours = parsed.data.expires_in_hours ?? 168;
    const res = await pool.query(
      `INSERT INTO board_share_links (board_id, token_hash, role, created_by, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5))
       RETURNING id`,
      [boardId, tokenHash, parsed.data.role, principal.user.id, expiresInHours],
    );
    const id = res.rows[0].id as string;
    return reply.code(201).send({
      id,
      url: `/s/${rawToken}`,
      token: rawToken,
    });
  });

  app.get("/api/boards/:boardId/share-links", async (request, reply) => {
    const boardId = parseUuid((request.params as { boardId?: unknown }).boardId, "board ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId, ["owner"]);
    const res = await pool.query(
      `SELECT id, role, expires_at, revoked_at, created_at
       FROM board_share_links
       WHERE board_id = $1
       ORDER BY created_at DESC`,
      [boardId],
    );
    return reply.code(200).send({ share_links: res.rows });
  });

  app.delete("/api/boards/:boardId/share-links/:id", async (request, reply) => {
    const params = request.params as { boardId?: unknown; id?: unknown };
    const boardId = parseUuid(params.boardId, "board ID");
    const linkId = parseUuid(params.id, "share link ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId, ["owner"]);
    await pool.query(
      "UPDATE board_share_links SET revoked_at = now() WHERE id = $1 AND board_id = $2",
      [linkId, boardId],
    );
    return reply.code(204).send();
  });

  app.post("/api/share/:token/accept", async (request, reply) => {
    const rawShareToken = (request.params as { token?: string }).token;
    if (!rawShareToken) {
      throw new HttpError(400, "BAD_REQUEST", "Missing share token");
    }
    const parsed = acceptShareLinkRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid share accept payload");
    }

    const linkRes = await pool.query(
      `SELECT id, board_id, role
       FROM board_share_links
       WHERE token_hash = $1
         AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > now())`,
      [hashOpaqueToken(rawShareToken)],
    );
    if (linkRes.rowCount !== 1) {
      throw new HttpError(404, "NOT_FOUND", "Share link not found or expired");
    }
    const link = linkRes.rows[0] as { id: string; board_id: string; role: string };
    const linkRole = boardRoleSchema.parse(link.role);

    const existingBearer = extractBearerToken(request);
    if (existingBearer) {
      const principal = await authenticateRequest(pool, request);
      const roleRank: Record<string, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 };
      const existingMember = await pool.query(
        "SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2",
        [link.board_id, principal.user.id],
      );
      let finalRole = linkRole;
      if (existingMember.rowCount === 1) {
        const currentRole = existingMember.rows[0].role as string;
        if ((roleRank[currentRole] ?? 0) >= (roleRank[linkRole] ?? 0)) {
          finalRole = boardRoleSchema.parse(currentRole);
        }
      }
      await pool.query(
        `INSERT INTO board_members (board_id, user_id, role, added_by)
         VALUES ($1, $2, $3, $2)
         ON CONFLICT (board_id, user_id)
         DO UPDATE SET role = EXCLUDED.role`,
        [link.board_id, principal.user.id, finalRole],
      );
      invalidateBoardRoleCache(link.board_id, principal.user.id);
      return reply.code(200).send({
        user: principal.user,
        board_id: link.board_id,
        role: finalRole,
      });
    }

    const displayName = parsed.data.display_name ?? "Guest";
    const sessionToken = generateOpaqueToken();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const userRes = await client.query(
        `INSERT INTO users (display_name, is_guest)
         VALUES ($1, true)
         RETURNING id, email, display_name, is_guest, is_system, created_at`,
        [displayName],
      );
      const guest = userRes.rows[0];
      await client.query(
        `INSERT INTO board_members (board_id, user_id, role, added_by)
         VALUES ($1, $2, $3, $2)`,
        [link.board_id, guest.id, linkRole],
      );
      await client.query(
        `INSERT INTO auth_tokens (user_id, token_hash, kind, expires_at)
         VALUES ($1, $2, 'session', now() + make_interval(hours => $3))`,
        [guest.id, hashOpaqueToken(sessionToken), config.sessionTtlHours],
      );
      await client.query("COMMIT");
      return reply.code(200).send({
        user: {
          ...guest,
          created_at: guest.created_at.toISOString(),
        },
        token: sessionToken,
        board_id: link.board_id,
        role: linkRole,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });
}
