import {
  BOARD_LIMITS,
  objectIdSchema,
  repairBoard,
  strictBoardObjectSchema,
  type BoardObject,
  type BoardRepair,
} from "@mirro/board-schema";
import { aiMarkerSchema } from "@mirro/contracts";
import * as Y from "yjs";

export type ValidationResult =
  | { ok: true }
  | { ok: false; code: 4400 | 4409; reason: string };

export interface Stage1Limits {
  yjsUpdateLimitBytes: number;
  yjsSyncStep2LimitBytes: number;
}

const MAX_INCREMENTAL_STRUCTS = 30_000;
const MAX_INCREMENTAL_DELETES = 10_000;
const MAX_SYNC_STEP2_STRUCTS = 200_000;
const MAX_SYNC_STEP2_DELETES = 50_000;

export function validateUpdateStage1(
  payload: Uint8Array,
  isSyncStep2: boolean,
  limits: Stage1Limits,
): ValidationResult {
  const byteLimit = isSyncStep2
    ? limits.yjsSyncStep2LimitBytes
    : limits.yjsUpdateLimitBytes;
  if (payload.byteLength > byteLimit) {
    return { ok: false, code: 4400, reason: "rejected:update-too-large" };
  }

  let decoded: ReturnType<typeof Y.decodeUpdate>;
  try {
    decoded = Y.decodeUpdate(payload);
  } catch {
    return { ok: false, code: 4400, reason: "rejected:malformed-update" };
  }

  const maxStructs = isSyncStep2 ? MAX_SYNC_STEP2_STRUCTS : MAX_INCREMENTAL_STRUCTS;
  if (decoded.structs.length > maxStructs) {
    return { ok: false, code: 4400, reason: "rejected:too-many-structs" };
  }

  let deleteRanges = 0;
  for (const items of decoded.ds.clients.values()) {
    deleteRanges += items.length;
  }
  const maxDeletes = isSyncStep2 ? MAX_SYNC_STEP2_DELETES : MAX_INCREMENTAL_DELETES;
  if (deleteRanges > maxDeletes) {
    return { ok: false, code: 4400, reason: "rejected:too-many-deletes" };
  }

  for (const struct of decoded.structs) {
    if (!(struct instanceof Y.Item)) {
      continue;
    }
    const { content } = struct;
    const isAllowedContent =
      content instanceof Y.ContentAny ||
      content instanceof Y.ContentDeleted ||
      (content instanceof Y.ContentType && content.type instanceof Y.Map);
    if (!isAllowedContent) {
      return { ok: false, code: 4400, reason: "rejected:disallowed-content" };
    }
    if (
      typeof struct.parent === "string" &&
      struct.parent !== "objects" &&
      struct.parent !== "boardMeta"
    ) {
      return { ok: false, code: 4400, reason: "rejected:invalid-root" };
    }
  }

  return { ok: true };
}

export function rebuildShadowDoc(liveDoc: Y.Doc): Y.Doc {
  const shadow = new Y.Doc();
  const state = Y.encodeStateAsUpdate(liveDoc);
  if (state.byteLength > 0) {
    Y.applyUpdate(shadow, state);
  }
  return shadow;
}

function readPlainObject(map: Y.Map<unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  map.forEach((value, key) => {
    if (value instanceof Y.Map) {
      result[key] = value.toJSON();
    } else {
      result[key] = value;
    }
  });
  return result;
}

function validateBoardMetaChanges(
  shadowMeta: Y.Map<unknown>,
  liveMeta: Y.Map<unknown>,
  changedMetaKeys: Set<string>,
): ValidationResult {
  for (const key of changedMetaKeys) {
    if (key === "schemaVersion") {
      if (liveMeta.has("schemaVersion")) {
        return { ok: false, code: 4400, reason: "rejected:immutable-schema-version" };
      }
      const value = shadowMeta.get("schemaVersion");
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
        return { ok: false, code: 4400, reason: "rejected:invalid-schema-version" };
      }
      continue;
    }

    if (key.startsWith("aiJob:")) {
      if (liveMeta.has(key)) {
        return { ok: false, code: 4400, reason: "rejected:immutable-ai-marker" };
      }
      const marker = shadowMeta.get(key);
      if (!aiMarkerSchema.safeParse(marker).success) {
        return { ok: false, code: 4400, reason: "rejected:invalid-ai-marker" };
      }
      continue;
    }

    return { ok: false, code: 4400, reason: "rejected:invalid-board-meta" };
  }
  return { ok: true };
}

export function validateUpdateOnShadow(
  shadowDoc: Y.Doc,
  liveDoc: Y.Doc,
  payload: Uint8Array,
): ValidationResult {
  const changedObjectIds = new Set<string>();
  const changedMetaKeys = new Set<string>();
  let invalidNesting = false;

  const objectsMap = shadowDoc.getMap("objects");
  const metaMap = shadowDoc.getMap("boardMeta");

  const observeObjects = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    for (const event of events) {
      if (event.target === objectsMap && event instanceof Y.YMapEvent) {
        for (const key of event.keysChanged) {
          changedObjectIds.add(key);
        }
      } else if (event.path.length >= 1 && typeof event.path[0] === "string") {
        changedObjectIds.add(event.path[0]);
      } else {
        invalidNesting = true;
      }
    }
  };

  const observeMeta = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    for (const event of events) {
      if (event.target === metaMap && event instanceof Y.YMapEvent) {
        for (const key of event.keysChanged) {
          changedMetaKeys.add(key);
        }
      } else if (event.path.length >= 1 && typeof event.path[0] === "string") {
        changedMetaKeys.add(event.path[0]);
      }
    }
  };

  objectsMap.observeDeep(observeObjects);
  metaMap.observeDeep(observeMeta);
  try {
    Y.applyUpdate(shadowDoc, payload);
  } catch {
    return { ok: false, code: 4400, reason: "rejected:apply-failed" };
  } finally {
    objectsMap.unobserveDeep(observeObjects);
    metaMap.unobserveDeep(observeMeta);
  }

  if (shadowDoc.store.pendingStructs !== null || shadowDoc.store.pendingDs !== null) {
    return { ok: false, code: 4409, reason: "resync" };
  }

  for (const rootName of shadowDoc.share.keys()) {
    if (rootName !== "objects" && rootName !== "boardMeta") {
      return { ok: false, code: 4400, reason: "rejected:invalid-root" };
    }
  }

  if (invalidNesting) {
    return { ok: false, code: 4400, reason: "rejected:invalid-nesting" };
  }

  const liveMeta = liveDoc.getMap("boardMeta");
  const metaCheck = validateBoardMetaChanges(metaMap, liveMeta, changedMetaKeys);
  if (!metaCheck.ok) {
    return metaCheck;
  }

  const liveObjects = liveDoc.getMap("objects");
  for (const key of changedObjectIds) {
    if (!objectIdSchema.safeParse(key).success) {
      return { ok: false, code: 4400, reason: "rejected:invalid-object-id" };
    }

    const entry = objectsMap.get(key);
    if (!(entry instanceof Y.Map)) {
      return { ok: false, code: 4400, reason: "rejected:object-not-map" };
    }

    const plain = readPlainObject(entry);
    if (plain.id !== key) {
      return { ok: false, code: 4400, reason: "rejected:id-mismatch" };
    }

    const parsed = strictBoardObjectSchema.safeParse(plain);
    if (!parsed.success) {
      return { ok: false, code: 4400, reason: "rejected:invalid-object" };
    }

    const existing = liveObjects.get(key);
    if (existing instanceof Y.Map) {
      const existingType = existing.get("type");
      if (existingType !== undefined && plain.type !== existingType) {
        return { ok: false, code: 4400, reason: "rejected:immutable-type" };
      }
      const existingCreatedAt = existing.get("createdAt");
      if (existingCreatedAt !== undefined && plain.createdAt !== existingCreatedAt) {
        return { ok: false, code: 4400, reason: "rejected:immutable-created-at" };
      }
    }
  }

  return { ok: true };
}

export function repairDocument(
  doc: Y.Doc,
  maxObjects: number = BOARD_LIMITS.maxObjects,
): { repairs: BoardRepair[]; update: Uint8Array | null } {
  const objectsMap = doc.getMap("objects");
  const input: BoardObject[] = [];
  objectsMap.forEach((value) => {
    if (!(value instanceof Y.Map)) {
      return;
    }
    const parsed = strictBoardObjectSchema.safeParse(readPlainObject(value));
    if (parsed.success) {
      input.push(parsed.data);
    }
  });

  const result = repairBoard(input, { maxObjects });
  if (result.repairs.length === 0) {
    return { repairs: [], update: null };
  }

  const repairedById = new Map(result.objects.map((obj) => [obj.id, obj]));
  let captured: Uint8Array | null = null;
  const onUpdate = (update: Uint8Array) => {
    captured = update;
  };
  doc.on("update", onUpdate);
  try {
    doc.transact(() => {
      for (const [id, repaired] of repairedById) {
        const yObj = objectsMap.get(id);
        if (!(yObj instanceof Y.Map)) {
          continue;
        }
        if (repaired.deleted === true && yObj.get("deleted") !== true) {
          yObj.set("deleted", true);
        }
        for (const refField of ["parentId", "sourceId", "targetId", "sourceAnchor", "targetAnchor"] as const) {
          if (repaired[refField] === undefined && yObj.has(refField)) {
            yObj.delete(refField);
          }
        }
      }
    }, { source: "local", context: { kind: "repair" } });
  } finally {
    doc.off("update", onUpdate);
  }

  return { repairs: result.repairs, update: captured };
}
