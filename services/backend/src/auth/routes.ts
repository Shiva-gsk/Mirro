import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { loginRequestSchema, registerRequestSchema } from "@mirro/contracts";
import type { BackendConfig } from "../config.js";
import { HttpError } from "../api/errors.js";
import { hashPassword, verifyPassword } from "./password.js";
import { authenticateRequest, generateOpaqueToken, hashOpaqueToken } from "./tokens.js";

export function registerAuthRoutes(
  app: FastifyInstance,
  options: { pool: Pool; config: BackendConfig },
): void {
  const { pool, config } = options;

  app.post("/api/auth/register", async (request, reply) => {
    const parsed = registerRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid registration payload");
    }

    const { email, password, display_name } = parsed.data;
    const passwordHash = await hashPassword(password);
    const token = generateOpaqueToken();
    const tokenHash = hashOpaqueToken(token);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query("SELECT id FROM users WHERE email = $1", [email]);
      if (existing.rowCount !== 0) {
        throw new HttpError(409, "EMAIL_IN_USE", "Email is already registered");
      }

      const userResult = await client.query(
        `INSERT INTO users (email, password_hash, display_name)
         VALUES ($1, $2, $3)
         RETURNING id, email, display_name, is_guest, is_system, created_at`,
        [email, passwordHash, display_name],
      );
      const userRow = userResult.rows[0] as {
        id: string;
        email: string | null;
        display_name: string;
        is_guest: boolean;
        is_system: boolean;
        created_at: Date;
      };

      await client.query(
        `INSERT INTO auth_tokens (user_id, token_hash, kind, expires_at)
         VALUES ($1, $2, 'session', now() + make_interval(hours => $3))`,
        [userRow.id, tokenHash, config.sessionTtlHours],
      );

      await client.query("COMMIT");
      return reply.code(201).send({
        user: {
          ...userRow,
          created_at: userRow.created_at.toISOString(),
        },
        token,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  app.post("/api/auth/login", async (request, reply) => {
    const parsed = loginRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid login payload");
    }

    const { email, password } = parsed.data;
    const userResult = await pool.query(
      `SELECT id, email, password_hash, display_name, is_guest, is_system, created_at
       FROM users
       WHERE email = $1`,
      [email],
    );
    if (userResult.rowCount !== 1) {
      throw new HttpError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }

    const userRow = userResult.rows[0] as {
      id: string;
      email: string | null;
      password_hash: string | null;
      display_name: string;
      is_guest: boolean;
      is_system: boolean;
      created_at: Date;
    };
    if (!userRow.password_hash || !(await verifyPassword(password, userRow.password_hash))) {
      throw new HttpError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }

    const token = generateOpaqueToken();
    const tokenHash = hashOpaqueToken(token);
    await pool.query(
      `INSERT INTO auth_tokens (user_id, token_hash, kind, expires_at)
       VALUES ($1, $2, 'session', now() + make_interval(hours => $3))`,
      [userRow.id, tokenHash, config.sessionTtlHours],
    );

    return reply.code(200).send({
      user: {
        id: userRow.id,
        email: userRow.email,
        display_name: userRow.display_name,
        is_guest: userRow.is_guest,
        is_system: userRow.is_system,
        created_at: userRow.created_at.toISOString(),
      },
      token,
    });
  });

  app.post("/api/auth/logout", async (request, reply) => {
    const principal = await authenticateRequest(pool, request);
    await pool.query(
      "UPDATE auth_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL",
      [principal.tokenHash],
    );
    return reply.code(204).send();
  });

  app.get("/api/me", async (request, reply) => {
    const principal = await authenticateRequest(pool, request);
    return reply.code(200).send({ user: principal.user });
  });
}
