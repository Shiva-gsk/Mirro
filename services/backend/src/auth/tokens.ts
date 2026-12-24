import { createHash, randomBytes } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { HttpError } from "../api/errors.js";

export type BoardRole = "owner" | "editor" | "commenter" | "viewer";

export interface AuthenticatedUser {
  id: string;
  email: string | null;
  display_name: string;
  is_guest: boolean;
  is_system: boolean;
  created_at: string;
}

export interface AuthPrincipal {
  user: AuthenticatedUser;
  tokenKind: "session" | "eval";
  tokenBoardId: string | null;
  tokenHash: Buffer;
}

const ROLE_CACHE_TTL_MS = 5_000;
const roleCache = new Map<string, { role: BoardRole | null; expiresAt: number }>();

export function generateOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashOpaqueToken(token: string): Buffer {
  return Buffer.from(createHash("sha256").update(token).digest());
}

export function invalidateBoardRoleCache(boardId: string, userId?: string): void {
  if (userId) {
    roleCache.delete(`${boardId}:${userId}`);
    return;
  }
  for (const key of roleCache.keys()) {
    if (key.startsWith(`${boardId}:`)) {
      roleCache.delete(key);
    }
  }
}

export function extractBearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (typeof header !== "string") {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
}

export async function authenticateRequest(
  pool: Pool,
  request: FastifyRequest,
): Promise<AuthPrincipal> {
  const rawToken = extractBearerToken(request);
  if (!rawToken) {
    throw new HttpError(401, "UNAUTHORIZED", "Missing or invalid bearer token");
  }
  const tokenHash = hashOpaqueToken(rawToken);
  const result = await pool.query(
    `SELECT u.id, u.email, u.display_name, u.is_guest, u.is_system, u.created_at,
            at.kind AS token_kind, at.board_id AS token_board_id
     FROM auth_tokens at
     JOIN users u ON u.id = at.user_id
     WHERE at.token_hash = $1
       AND at.expires_at > now()
       AND at.revoked_at IS NULL`,
    [tokenHash],
  );
  if (result.rowCount !== 1) {
    throw new HttpError(401, "UNAUTHORIZED", "Invalid or expired token");
  }
  const row = result.rows[0] as {
    id: string;
    email: string | null;
    display_name: string;
    is_guest: boolean;
    is_system: boolean;
    created_at: Date | string;
    token_kind: "session" | "eval";
    token_board_id: string | null;
  };
  return {
    user: {
      id: row.id,
      email: row.email,
      display_name: row.display_name,
      is_guest: row.is_guest,
      is_system: row.is_system,
      created_at:
        row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    },
    tokenKind: row.token_kind,
    tokenBoardId: row.token_board_id,
    tokenHash,
  };
}

export async function requireBoardRole(
  pool: Pool,
  principal: AuthPrincipal,
  boardId: string,
  allowedRoles?: BoardRole[],
): Promise<BoardRole> {
  if (principal.tokenKind === "eval" && principal.tokenBoardId !== boardId) {
    throw new HttpError(403, "FORBIDDEN", "Token is not scoped to this board");
  }

  const cacheKey = `${boardId}:${principal.user.id}`;
  const cached = roleCache.get(cacheKey);
  let role: BoardRole | null;
  if (cached && cached.expiresAt > Date.now()) {
    role = cached.role;
  } else {
    const boardCheck = await pool.query("SELECT id FROM boards WHERE id = $1", [boardId]);
    if (boardCheck.rowCount !== 1) {
      throw new HttpError(404, "NOT_FOUND", "Board not found");
    }
    const member = await pool.query(
      "SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2",
      [boardId, principal.user.id],
    );
    role = member.rowCount === 1 ? (member.rows[0].role as BoardRole) : null;
    roleCache.set(cacheKey, { role, expiresAt: Date.now() + ROLE_CACHE_TTL_MS });
  }

  if (!role) {
    throw new HttpError(403, "FORBIDDEN", "Not a member of this board");
  }
  if (allowedRoles && !allowedRoles.includes(role)) {
    throw new HttpError(403, "FORBIDDEN", "Insufficient board permissions");
  }
  return role;
}
