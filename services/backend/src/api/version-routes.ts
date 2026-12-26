import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import * as Y from "yjs";
import { safeRead } from "@mirro/board-schema";
import {
  createVersionRequestSchema,
  restoreVersionRequestSchema,
  uuidSchema,
} from "@mirro/contracts";
import { authenticateRequest, requireBoardRole } from "../auth/tokens.js";
import type { BackendConfig } from "../config.js";
import type { MutationGateway } from "../gateway/mutation-gateway.js";
import { loadBoardDocument } from "../realtime/loader.js";
import { HttpError } from "./errors.js";

function parseUuid(raw: unknown, label: string): string {
  const parsed = uuidSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(400, "BAD_REQUEST", `Invalid ${label}`);
  }
  return parsed.data;
}

function readObjectsFromState(stateBuffer: Buffer, encoding: "raw" | "gzip") {
  const raw = encoding === "gzip" ? gunzipSync(stateBuffer) : stateBuffer;
  const doc = new Y.Doc();
  if (raw.byteLength > 0) {
    Y.applyUpdate(doc, new Uint8Array(raw));
  }
  const items: unknown[] = [];
  doc.getMap("objects").forEach((val) => {
    if (val instanceof Y.Map) {
      items.push(val.toJSON());
    }
  });
  return safeRead(items, { includeDeleted: false });
}

export async function pruneAutoVersions(
  pool: Pool,
  boardId: string,
  versionAutoKeep: number,
): Promise<void> {
  await pool.query(
    `DELETE FROM board_versions
     WHERE board_id = $1
       AND kind = 'checkpoint'
       AND id NOT IN (
         SELECT id FROM board_versions
         WHERE board_id = $1 AND kind = 'checkpoint'
         ORDER BY created_at DESC
         LIMIT $2
       )`,
    [boardId, versionAutoKeep],
  );
}

export function registerVersionRoutes(
  app: FastifyInstance,
  options: { pool: Pool; config: BackendConfig; gateway: MutationGateway },
): void {
  const { pool, gateway } = options;

  app.get("/api/boards/:boardId/versions", async (request, reply) => {
    const boardId = parseUuid((request.params as { boardId?: unknown }).boardId, "board ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId);

    const res = await pool.query(
      `SELECT id, label, kind, created_by, created_at
       FROM board_versions
       WHERE board_id = $1
       ORDER BY created_at DESC`,
      [boardId],
    );
    return reply.code(200).send({
      versions: res.rows.map((r) => ({
        ...r,
        created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      })),
    });
  });

  app.post("/api/boards/:boardId/versions", async (request, reply) => {
    const boardId = parseUuid((request.params as { boardId?: unknown }).boardId, "board ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId, ["owner", "editor"]);

    const parsed = createVersionRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid version payload");
    }

    const doc = await loadBoardDocument(pool, boardId);
    const rawState = Y.encodeStateAsUpdate(doc);
    const compressed = gzipSync(rawState);
    const stateHash = createHash("sha256").update(rawState).digest("hex");

    const res = await pool.query(
      `INSERT INTO board_versions (board_id, label, kind, state, encoding, raw_bytes, state_hash, created_by)
       VALUES ($1, $2, 'manual', $3, 'gzip', $4, $5, $6)
       RETURNING id, label, kind, created_by, created_at`,
      [boardId, parsed.data.label, compressed, rawState.byteLength, stateHash, principal.user.id],
    );
    const row = res.rows[0];
    return reply.code(201).send({
      version: {
        ...row,
        created_at: row.created_at.toISOString(),
      },
    });
  });

  app.get("/api/boards/:boardId/versions/:versionId/objects", async (request, reply) => {
    const params = request.params as { boardId?: unknown; versionId?: unknown };
    const boardId = parseUuid(params.boardId, "board ID");
    const versionId = parseUuid(params.versionId, "version ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId);

    const res = await pool.query(
      "SELECT state, encoding FROM board_versions WHERE id = $1 AND board_id = $2",
      [versionId, boardId],
    );
    if (res.rowCount !== 1) {
      throw new HttpError(404, "NOT_FOUND", "Version not found");
    }
    const row = res.rows[0] as { state: Buffer; encoding: "raw" | "gzip" };
    const objects = readObjectsFromState(row.state, row.encoding);
    return reply.code(200).send({ objects });
  });

  app.post("/api/boards/:boardId/versions/:versionId/restore", async (request, reply) => {
    const params = request.params as { boardId?: unknown; versionId?: unknown };
    const boardId = parseUuid(params.boardId, "board ID");
    const versionId = parseUuid(params.versionId, "version ID");
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId, ["owner", "editor"]);

    const parsed = restoreVersionRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Restore requires { confirm: true }");
    }

    const targetRes = await pool.query(
      "SELECT label, state, encoding FROM board_versions WHERE id = $1 AND board_id = $2",
      [versionId, boardId],
    );
    if (targetRes.rowCount !== 1) {
      throw new HttpError(404, "NOT_FOUND", "Version not found");
    }
    const targetRow = targetRes.rows[0] as {
      label: string | null;
      state: Buffer;
      encoding: "raw" | "gzip";
    };
    const targetObjects = readObjectsFromState(targetRow.state, targetRow.encoding);
    const targetById = new Map(targetObjects.map((o) => [o.id, o]));

    // 1. Save restore_backup of current state first
    const currentDoc = await loadBoardDocument(pool, boardId);
    const backupRaw = Y.encodeStateAsUpdate(currentDoc);
    const backupCompressed = gzipSync(backupRaw);
    const backupHash = createHash("sha256").update(backupRaw).digest("hex");
    const backupRes = await pool.query(
      `INSERT INTO board_versions (board_id, label, kind, state, encoding, raw_bytes, state_hash, created_by)
       VALUES ($1, $2, 'restore_backup', $3, 'gzip', $4, $5, $6)
       RETURNING id`,
      [
        boardId,
        `Backup before restoring ${targetRow.label ?? versionId}`,
        backupCompressed,
        backupRaw.byteLength,
        backupHash,
        principal.user.id,
      ],
    );
    const backupVersionId = backupRes.rows[0].id as string;

    // 2. Compensating transaction via MutationGateway
    const tx = await gateway.applyDocTransaction({
      boardId,
      origin: "restore",
      actorId: principal.user.id,
      requestId: `restore:${versionId}:${request.id}`,
      mutate(doc) {
        const objectsMap = doc.getMap("objects");
        const now = Date.now();
        let mutated = false;

        // Tombstone live objects absent in target version
        objectsMap.forEach((val, key) => {
          if (val instanceof Y.Map && val.get("deleted") !== true && !targetById.has(key)) {
            val.set("deleted", true);
            val.set("deletedAt", now);
            mutated = true;
          }
        });

        // Restore/overwrite target objects
        for (const [id, obj] of targetById) {
          let yObj = objectsMap.get(id);
          if (!(yObj instanceof Y.Map)) {
            yObj = new Y.Map<unknown>();
            objectsMap.set(id, yObj);
          }
          const target = yObj as Y.Map<unknown>;
          target.delete("deleted");
          target.delete("deletedAt");
          for (const [k, v] of Object.entries(obj)) {
            if (v === undefined) continue;
            if (k === "style" && typeof v === "object" && v !== null) {
              const styleMap = new Y.Map<unknown>();
              for (const [sk, sv] of Object.entries(v)) {
                if (sv !== undefined) styleMap.set(sk, sv);
              }
              target.set("style", styleMap);
            } else {
              target.set(k, v);
            }
          }
          mutated = true;
        }
        return mutated;
      },
    });

    return reply.code(200).send({
      backup_version_id: backupVersionId,
      update_id: tx.updateId ?? `noop:${backupVersionId}`,
    });
  });
}
