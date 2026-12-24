import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import type { BackendConfig } from "../config.js";
import { generateOpaqueToken, hashOpaqueToken } from "../auth/tokens.js";

export function registerEvalRoutes(
  app: FastifyInstance,
  options: { pool: Pool; config: BackendConfig },
): void {
  const { pool, config } = options;
  if (!config.evalMode) {
    return;
  }

  app.post("/api/eval/session", async (_request, reply) => {
    const ownerToken = generateOpaqueToken();
    const editorToken = generateOpaqueToken();
    const commenterToken = generateOpaqueToken();
    const viewerToken = generateOpaqueToken();

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const usersResult = await client.query(
        `INSERT INTO users (display_name)
         VALUES ('Eval Owner'), ('Eval Editor'), ('Eval Commenter'), ('Eval Viewer')
         RETURNING id`,
      );
      const ownerId = usersResult.rows[0].id as string;
      const editorId = usersResult.rows[1].id as string;
      const commenterId = usersResult.rows[2].id as string;
      const viewerId = usersResult.rows[3].id as string;

      const workspaceResult = await client.query(
        `INSERT INTO workspaces (name, created_by)
         VALUES ('Eval Workspace', $1)
         RETURNING id`,
        [ownerId],
      );
      const workspaceId = workspaceResult.rows[0].id as string;

      await client.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
        [workspaceId, ownerId],
      );

      const boardResult = await client.query(
        `INSERT INTO boards (workspace_id, name, created_by)
         VALUES ($1, 'Eval Board', $2)
         RETURNING id`,
        [workspaceId, ownerId],
      );
      const boardId = boardResult.rows[0].id as string;

      await client.query(
        `INSERT INTO board_members (board_id, user_id, role, added_by)
         VALUES ($1, $2, 'owner', $2),
                ($1, $3, 'editor', $2),
                ($1, $4, 'commenter', $2),
                ($1, $5, 'viewer', $2)`,
        [boardId, ownerId, editorId, commenterId, viewerId],
      );

      await client.query(
        `INSERT INTO auth_tokens (user_id, token_hash, kind, board_id, expires_at)
         VALUES ($1, $2, 'eval', $9, now() + make_interval(hours => $10)),
                ($3, $4, 'eval', $9, now() + make_interval(hours => $10)),
                ($5, $6, 'eval', $9, now() + make_interval(hours => $10)),
                ($7, $8, 'eval', $9, now() + make_interval(hours => $10))`,
        [
          ownerId,
          hashOpaqueToken(ownerToken),
          editorId,
          hashOpaqueToken(editorToken),
          commenterId,
          hashOpaqueToken(commenterToken),
          viewerId,
          hashOpaqueToken(viewerToken),
          boardId,
          config.sessionTtlHours,
        ],
      );

      await client.query("COMMIT");
      return reply.code(201).send({
        board_id: boardId,
        owner_token: ownerToken,
        editor_token: editorToken,
        commenter_token: commenterToken,
        viewer_token: viewerToken,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });
}
