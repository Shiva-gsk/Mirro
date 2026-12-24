import { createHash } from "node:crypto";
import type { Pool } from "pg";
import * as Y from "yjs";
import {
  safeRead,
  type BoardObject,
  type BoardObjectPatch,
  type StrictBoardObjectDraft,
} from "@mirro/board-schema";
import type { GatewayCommand, GatewayContext } from "@mirro/contracts";
import { HttpError } from "../api/errors.js";
import { loadBoardDocument } from "../realtime/loader.js";
import type { PersistOrigin } from "../realtime/persist-queue.js";
import type { RealtimeServer } from "../realtime/server.js";

export interface MutationGateway {
  apply(
    ctx: GatewayContext,
    command: GatewayCommand,
  ): Promise<{ updateId: string; objects: BoardObject[] }>;
  read(boardId: string): Promise<BoardObject[]>;
  applyDocTransaction(options: {
    boardId: string;
    origin: PersistOrigin;
    actorId: string;
    requestId: string;
    mutate: (doc: Y.Doc) => boolean;
  }): Promise<{ updateId: string | null; doc: Y.Doc }>;
}

function writeObjectToYMap(
  objectsMap: Y.Map<unknown>,
  obj: Record<string, unknown>,
  id: string,
): void {
  let yObj = objectsMap.get(id);
  if (!(yObj instanceof Y.Map)) {
    yObj = new Y.Map<unknown>();
    objectsMap.set(id, yObj);
  }
  const target = yObj as Y.Map<unknown>;
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) {
      continue;
    }
    if (key === "style" && value && typeof value === "object" && !Array.isArray(value)) {
      let styleMap = target.get("style");
      if (!(styleMap instanceof Y.Map)) {
        styleMap = new Y.Map<unknown>();
        target.set("style", styleMap);
      }
      const styleTarget = styleMap as Y.Map<unknown>;
      for (const [sk, sv] of Object.entries(value)) {
        if (sv === undefined) {
          styleTarget.delete(sk);
        } else {
          styleTarget.set(sk, sv);
        }
      }
    } else {
      target.set(key, value);
    }
  }
}

function readAllObjectsFromDoc(doc: Y.Doc): BoardObject[] {
  const objectsMap = doc.getMap("objects");
  const raw: unknown[] = [];
  objectsMap.forEach((value) => {
    if (value instanceof Y.Map) {
      raw.push(value.toJSON());
    }
  });
  return safeRead(raw, { includeDeleted: false });
}

function maxZInDoc(doc: Y.Doc): number {
  const objectsMap = doc.getMap("objects");
  let maxZ = 0;
  objectsMap.forEach((value) => {
    if (value instanceof Y.Map) {
      const z = value.get("z");
      if (typeof z === "number" && Number.isFinite(z) && z > maxZ) {
        maxZ = z;
      }
    }
  });
  return maxZ;
}

function applyPatchToYMap(yObj: Y.Map<unknown>, patch: BoardObjectPatch): void {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      continue;
    }
    if (key === "style" && value && typeof value === "object") {
      let styleMap = yObj.get("style");
      if (!(styleMap instanceof Y.Map)) {
        styleMap = new Y.Map<unknown>();
        yObj.set("style", styleMap);
      }
      const styleTarget = styleMap as Y.Map<unknown>;
      for (const [sk, sv] of Object.entries(value)) {
        if (sv === undefined) {
          styleTarget.delete(sk);
        } else {
          styleTarget.set(sk, sv);
        }
      }
    } else {
      yObj.set(key, value);
    }
  }
}

export function createMutationGateway(options: {
  pool: Pool;
  realtime?: RealtimeServer;
}): MutationGateway {
  const { pool, realtime } = options;

  async function buildReplica(boardId: string): Promise<Y.Doc> {
    const live = realtime?.getLiveDocument(boardId);
    if (live) {
      const replica = new Y.Doc();
      const state = Y.encodeStateAsUpdate(live);
      if (state.byteLength > 0) {
        Y.applyUpdate(replica, state);
      }
      return replica;
    }
    return loadBoardDocument(pool, boardId);
  }

  async function commitAndPublish(
    boardId: string,
    update: Uint8Array,
    origin: PersistOrigin,
    actorId: string,
    requestId: string,
    role: "owner" | "editor" | "commenter" | "viewer",
  ): Promise<string> {
    const updateId = createHash("sha256")
      .update(`gateway:${boardId}:${requestId}`)
      .digest("hex");

    if (realtime) {
      const queue = realtime.getPersistQueue(boardId);
      await queue.enqueueAndWait({
        updateId,
        payload: update,
        origin,
        actorId,
      });
      if (realtime.getLiveDocument(boardId)) {
        const direct = await realtime.openDirectConnection(boardId, {
          kind: "gateway",
          boardId,
          userId: actorId,
          role,
          actorId,
          skipPersist: true,
        });
        try {
          await direct.transact((liveDoc) => {
            Y.applyUpdate(liveDoc, update, "gateway");
          });
        } finally {
          await direct.disconnect();
        }
      }
    } else {
      const { BoardPersistQueue } = await import("../realtime/persist-queue.js");
      const queue = new BoardPersistQueue({ pool, boardId });
      await queue.enqueueAndWait({
        updateId,
        payload: update,
        origin,
        actorId,
      });
    }

    return updateId;
  }

  function applyCommandOnDoc(
    doc: Y.Doc,
    command: GatewayCommand,
    actorId: string,
  ): boolean {
    const objectsMap = doc.getMap("objects");
    const now = Date.now();
    let mutated = false;

    const createOne = (draft: StrictBoardObjectDraft, nextZ: number) => {
      if (objectsMap.has(draft.id)) {
        return;
      }
      const obj: Record<string, unknown> = {
        ...draft,
        z: draft.z ?? nextZ,
        createdBy: actorId,
        createdAt: draft.createdAt ?? now,
      };
      writeObjectToYMap(objectsMap, obj, draft.id);
      mutated = true;
    };

    switch (command.type) {
      case "object.create": {
        const nextZ = maxZInDoc(doc) + 1;
        createOne(command.object, nextZ);
        break;
      }
      case "objects.batchCreate": {
        let nextZ = maxZInDoc(doc) + 1;
        for (const draft of command.objects) {
          createOne(draft, nextZ);
          nextZ += 1;
        }
        break;
      }
      case "object.patch": {
        const yObj = objectsMap.get(command.id);
        if (!(yObj instanceof Y.Map) || yObj.get("deleted") === true) {
          throw new HttpError(404, "NOT_FOUND", "Object not found");
        }
        applyPatchToYMap(yObj, command.patch);
        mutated = true;
        break;
      }
      case "objects.batchPatch": {
        for (const item of command.patches) {
          const yObj = objectsMap.get(item.id);
          if (yObj instanceof Y.Map && yObj.get("deleted") !== true) {
            applyPatchToYMap(yObj, item.patch);
            mutated = true;
          }
        }
        break;
      }
      case "object.delete": {
        const yObj = objectsMap.get(command.id);
        if (!(yObj instanceof Y.Map)) {
          throw new HttpError(404, "NOT_FOUND", "Object not found");
        }
        if (yObj.get("deleted") !== true) {
          yObj.set("deleted", true);
          yObj.set("deletedAt", now);
          mutated = true;
        }
        break;
      }
      case "objects.batchDelete": {
        for (const id of command.ids) {
          const yObj = objectsMap.get(id);
          if (yObj instanceof Y.Map && yObj.get("deleted") !== true) {
            yObj.set("deleted", true);
            yObj.set("deletedAt", now);
            mutated = true;
          }
        }
        break;
      }
      case "object.restore": {
        const yObj = objectsMap.get(command.id);
        if (!(yObj instanceof Y.Map)) {
          throw new HttpError(404, "NOT_FOUND", "Object not found");
        }
        if (yObj.get("deleted") === true) {
          yObj.delete("deleted");
          yObj.delete("deletedAt");
          mutated = true;
        }
        break;
      }
    }

    return mutated;
  }

  return {
    async read(boardId: string): Promise<BoardObject[]> {
      const doc = await buildReplica(boardId);
      return readAllObjectsFromDoc(doc);
    },

    async apply(ctx: GatewayContext, command: GatewayCommand) {
      if (ctx.principal.role !== "owner" && ctx.principal.role !== "editor") {
        throw new HttpError(403, "FORBIDDEN", "Insufficient permissions to mutate board");
      }

      const replica = await buildReplica(ctx.boardId);
      let captured: Uint8Array | null = null;
      const listener = (update: Uint8Array) => {
        captured = update;
      };
      replica.on("update", listener);
      let mutated = false;
      try {
        replica.transact(() => {
          mutated = applyCommandOnDoc(replica, command, ctx.principal.userId);
        });
      } finally {
        replica.off("update", listener);
      }

      if (!mutated || !captured) {
        return {
          updateId: createHash("sha256")
            .update(`gateway:${ctx.boardId}:${ctx.requestId}:noop`)
            .digest("hex"),
          objects: readAllObjectsFromDoc(replica),
        };
      }

      try {
        const updateId = await commitAndPublish(
          ctx.boardId,
          captured,
          ctx.origin,
          ctx.principal.userId,
          ctx.requestId,
          ctx.principal.role,
        );
        return {
          updateId,
          objects: readAllObjectsFromDoc(replica),
        };
      } catch (error) {
        if (error instanceof HttpError) {
          throw error;
        }
        throw new HttpError(503, "PERSISTENCE_UNAVAILABLE", "Persistence unavailable");
      }
    },

    async applyDocTransaction(txOptions) {
      const replica = await buildReplica(txOptions.boardId);
      let captured: Uint8Array | null = null;
      let mutated = false;
      const listener = (update: Uint8Array) => {
        captured = update;
      };
      replica.on("update", listener);
      try {
        replica.transact(() => {
          mutated = txOptions.mutate(replica);
        });
      } finally {
        replica.off("update", listener);
      }
      if (!mutated || !captured) {
        return { updateId: null, doc: replica };
      }
      const updateId = await commitAndPublish(
        txOptions.boardId,
        captured,
        txOptions.origin,
        txOptions.actorId,
        txOptions.requestId,
        "owner",
      );
      return { updateId, doc: replica };
    },
  };
}
