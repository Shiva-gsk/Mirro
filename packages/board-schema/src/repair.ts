import { BOARD_LIMITS } from "./constants.js";
import { breakParentCycles } from "./cycles.js";
import type { BoardObject } from "./object.js";
import { collectValidObjects } from "./safe-read.js";

export type BoardRepairReason = "parent_not_frame" | "dangling_reference" | "frame_cycle" | "object_overflow";

export interface BoardRepair {
  reason: BoardRepairReason;
  objectId: string;
  field?: "parentId" | "sourceId" | "targetId";
}

export interface RepairBoardOptions {
  maxObjects?: number;
  walkLimit?: number;
}

export interface RepairBoardResult {
  objects: BoardObject[];
  repairs: BoardRepair[];
}

function compareById(a: BoardObject, b: BoardObject): number {
  if (a.id === b.id) {
    return 0;
  }
  return a.id < b.id ? -1 : 1;
}

function compareByZThenId(a: BoardObject, b: BoardObject): number {
  if (a.z !== b.z) {
    return a.z - b.z;
  }
  return compareById(a, b);
}

function compareRepairs(a: BoardRepair, b: BoardRepair): number {
  if (a.objectId !== b.objectId) {
    return a.objectId < b.objectId ? -1 : 1;
  }
  if (a.reason !== b.reason) {
    return a.reason < b.reason ? -1 : 1;
  }
  const aField = a.field ?? "";
  const bField = b.field ?? "";
  if (aField === bField) {
    return 0;
  }
  return aField < bField ? -1 : 1;
}

export function repairBoard(input: unknown, options: RepairBoardOptions = {}): RepairBoardResult {
  const objects = collectValidObjects(input);
  const repairs: BoardRepair[] = [];
  const byId = new Map(objects.map((object) => [object.id, object]));
  const sortedObjects = [...objects].sort(compareById);

  const maxObjects = options.maxObjects ?? BOARD_LIMITS.maxObjects;
  const liveBeforeOverflow = objects.filter((object) => object.deleted !== true);
  if (liveBeforeOverflow.length > maxObjects) {
    const oldestFirst = [...liveBeforeOverflow].sort((a, b) => {
      const aCreated = a.createdAt ?? 0;
      const bCreated = b.createdAt ?? 0;
      if (aCreated !== bCreated) {
        return aCreated - bCreated;
      }
      return compareById(a, b);
    });

    const excess = liveBeforeOverflow.length - maxObjects;
    for (const object of oldestFirst.slice(oldestFirst.length - excess)) {
      object.deleted = true;
      repairs.push({ reason: "object_overflow", objectId: object.id });
    }
  }

  const liveObjects = objects.filter((object) => object.deleted !== true);
  const liveIds = new Set(liveObjects.map((object) => object.id));
  const liveFrameIds = new Set(
    liveObjects.filter((object) => object.type === "frame").map((object) => object.id),
  );

  for (const object of sortedObjects) {
    if (object.parentId !== undefined) {
      if (object.parentId !== object.id && !liveFrameIds.has(object.parentId)) {
        delete object.parentId;
        repairs.push({ reason: "parent_not_frame", objectId: object.id, field: "parentId" });
      }
    }

    for (const field of ["sourceId", "targetId"] as const) {
      const reference = object[field];
      if (reference !== undefined && (reference === object.id || !liveIds.has(reference))) {
        delete object[field];
        repairs.push({ reason: "dangling_reference", objectId: object.id, field });
      }
    }
  }

  breakParentCycles(objects, (target) => {
    repairs.push({ reason: "frame_cycle", objectId: target.id, field: "parentId" });
  });

  const walkLimit = options.walkLimit ?? BOARD_LIMITS.maxParentWalk;
  for (const object of sortedObjects) {
    if (object.parentId === undefined) {
      continue;
    }

    let depth = 0;
    const seen = new Set<string>();
    let current: string | undefined = object.parentId;

    while (current !== undefined && !seen.has(current)) {
      seen.add(current);
      depth += 1;
      if (depth > walkLimit) {
        break;
      }
      current = byId.get(current)?.parentId;
    }

    if (depth > walkLimit) {
      delete object.parentId;
      repairs.push({ reason: "frame_cycle", objectId: object.id, field: "parentId" });
    }
  }

  repairs.sort(compareRepairs);
  objects.sort(compareByZThenId);

  return { objects, repairs };
}
