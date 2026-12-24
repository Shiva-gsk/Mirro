import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { objectIdSchema } from "@mirro/board-schema";
import {
  createObjectRequestSchema,
  patchObjectRequestSchema,
  uuidSchema,
} from "@mirro/contracts";
import { authenticateRequest, requireBoardRole } from "../auth/tokens.js";
import type { MutationGateway } from "../gateway/mutation-gateway.js";
import { HttpError } from "./errors.js";

function generateObjectId(): string {
  return `obj_${randomBytes(8).toString("hex")}`;
}

function deterministicObjectId(boardId: string, userId: string, key: string): string {
  const hex = createHash("sha256")
    .update(`${boardId}:${userId}:${key}`)
    .digest("hex")
    .slice(0, 24);
  return `obj_${hex}`;
}

function parseBoardIdParam(raw: unknown): string {
  const parsed = uuidSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(400, "BAD_REQUEST", "Invalid board ID");
  }
  return parsed.data;
}

export function registerBoardObjectRoutes(
  app: FastifyInstance,
  options: { pool: Pool; gateway: MutationGateway },
): void {
  const { pool, gateway } = options;

  app.get("/api/boards/:boardId/objects", async (request, reply) => {
    const boardId = parseBoardIdParam((request.params as { boardId?: unknown }).boardId);
    const principal = await authenticateRequest(pool, request);
    await requireBoardRole(pool, principal, boardId);
    const objects = await gateway.read(boardId);
    return reply.code(200).send({ objects });
  });

  app.post("/api/boards/:boardId/objects", async (request, reply) => {
    const boardId = parseBoardIdParam((request.params as { boardId?: unknown }).boardId);
    const principal = await authenticateRequest(pool, request);
    const role = await requireBoardRole(pool, principal, boardId, ["owner", "editor"]);

    const parsed = createObjectRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid board object payload");
    }

    const idemHeader = request.headers["idempotency-key"];
    let idempotencyKey: string | undefined;
    if (typeof idemHeader === "string" && idemHeader.length > 0) {
      const parsedKey = uuidSchema.safeParse(idemHeader);
      if (!parsedKey.success) {
        throw new HttpError(400, "BAD_REQUEST", "Invalid Idempotency-Key header");
      }
      idempotencyKey = parsedKey.data;
    }

    const objectId = idempotencyKey
      ? deterministicObjectId(boardId, principal.user.id, idempotencyKey)
      : generateObjectId();

    await gateway.apply(
      {
        principal: { userId: principal.user.id, role },
        boardId,
        requestId: idempotencyKey ? `idem:${idempotencyKey}` : request.id,
        origin: principal.tokenKind === "eval" ? "eval" : "user",
      },
      {
        type: "object.create",
        object: {
          ...parsed.data,
          id: objectId,
        },
      },
    );

    return reply.code(201).send({ id: objectId });
  });

  app.patch("/api/boards/:boardId/objects/:id", async (request, reply) => {
    const params = request.params as { boardId?: unknown; id?: unknown };
    const boardId = parseBoardIdParam(params.boardId);
    const idParsed = objectIdSchema.safeParse(params.id);
    if (!idParsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid object ID");
    }
    const objectId = idParsed.data;

    const principal = await authenticateRequest(pool, request);
    const role = await requireBoardRole(pool, principal, boardId, ["owner", "editor"]);

    const parsed = patchObjectRequestSchema.safeParse(request.body);
    if (!parsed.success || Object.keys(parsed.data).length === 0) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid or empty patch payload");
    }

    const result = await gateway.apply(
      {
        principal: { userId: principal.user.id, role },
        boardId,
        requestId: request.id,
        origin: principal.tokenKind === "eval" ? "eval" : "user",
      },
      {
        type: "object.patch",
        id: objectId,
        patch: parsed.data,
      },
    );

    const updated = result.objects.find((obj) => obj.id === objectId);
    if (!updated) {
      throw new HttpError(404, "NOT_FOUND", "Object not found");
    }
    return reply.code(200).send(updated);
  });

  app.delete("/api/boards/:boardId/objects/:id", async (request, reply) => {
    const params = request.params as { boardId?: unknown; id?: unknown };
    const boardId = parseBoardIdParam(params.boardId);
    const idParsed = objectIdSchema.safeParse(params.id);
    if (!idParsed.success) {
      throw new HttpError(400, "BAD_REQUEST", "Invalid object ID");
    }
    const objectId = idParsed.data;

    const principal = await authenticateRequest(pool, request);
    const role = await requireBoardRole(pool, principal, boardId, ["owner", "editor"]);

    await gateway.apply(
      {
        principal: { userId: principal.user.id, role },
        boardId,
        requestId: request.id,
        origin: principal.tokenKind === "eval" ? "eval" : "user",
      },
      {
        type: "object.delete",
        id: objectId,
      },
    );

    return reply.code(204).send();
  });
}
