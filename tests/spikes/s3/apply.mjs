import { createHash } from "node:crypto";
import * as Y from "yjs";
import { aiMarkerSchema, aiProposalSchema } from "@mirro/contracts";

export function aiMarkerKey(jobId) {
  return `aiJob:${jobId}`;
}

function parseUuidBytes(uuid) {
  if (typeof uuid !== "string" || !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(uuid)) {
    throw new Error(`Invalid UUID namespace: ${uuid}`);
  }
  return Buffer.from(uuid.replaceAll("-", ""), "hex");
}

/**
 * RFC 4122 UUIDv5 (SHA-1, name-based) using the job ID as namespace and the
 * proposal key as name (ai-spec §4). Deterministic across client and server.
 */
export function uuidV5(namespaceUuid, name) {
  const namespace = parseUuidBytes(namespaceUuid);
  const hash = createHash("sha1").update(namespace).update(Buffer.from(String(name), "utf8")).digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function boardObjectToYMap(object) {
  const map = new Y.Map();
  for (const [key, value] of Object.entries(object)) {
    if (value === undefined) {
      continue;
    }
    if (key === "style" && value && typeof value === "object") {
      const style = new Y.Map();
      for (const [styleKey, styleValue] of Object.entries(value)) {
        if (styleValue !== undefined) {
          style.set(styleKey, styleValue);
        }
      }
      map.set("style", style);
    } else {
      map.set(key, value);
    }
  }
  return map;
}

export function writeBoardObject(doc, object) {
  doc.getMap("objects").set(object.id, boardObjectToYMap(object));
}

function yMapToObject(map) {
  const result = {};
  for (const [key, value] of map.entries()) {
    result[key] = value instanceof Y.Map ? yMapToObject(value) : value;
  }
  return result;
}

export function readObject(doc, id) {
  const map = doc.getMap("objects").get(id);
  if (!(map instanceof Y.Map)) {
    return undefined;
  }
  return yMapToObject(map);
}

/**
 * Canonical plain-object projection used by convergence assertions. Object
 * order is sorted by ID; AI markers are copied out of boardMeta.
 */
export function readBoardState(doc) {
  const objects = [];
  for (const map of doc.getMap("objects").values()) {
    if (map instanceof Y.Map) {
      objects.push(yMapToObject(map));
    }
  }
  objects.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const markers = {};
  for (const [key, value] of doc.getMap("boardMeta").entries()) {
    if (key.startsWith("aiJob:")) {
      markers[key] = { ...value };
    }
  }
  return {
    schemaVersion: doc.getMap("boardMeta").get("schemaVersion") ?? null,
    objects,
    markers,
  };
}

export function createUndoManager(doc, origin) {
  return new Y.UndoManager(doc.getMap("objects"), {
    trackedOrigins: new Set([origin]),
    captureTimeout: 0,
  });
}

function matchesExpected(map, expected) {
  for (const [key, value] of Object.entries(expected)) {
    const wanted = value === null ? undefined : value;
    if (map.get(key) !== wanted) {
      return false;
    }
  }
  return true;
}

function matchesSet(map, set) {
  for (const [key, value] of Object.entries(set)) {
    if (value === undefined) {
      continue;
    }
    if (map.get(key) !== value) {
      return false;
    }
  }
  return true;
}

/**
 * Applies a validated AI proposal inside one Yjs transaction and writes the
 * write-once `aiJob:<jobId>` marker in the same transaction for the client
 * path (undoOrigin) or the server gateway path (origin=ai). Skips existing
 * object IDs (including tombstoned ones) and stale patches.
 */
export function applyProposal(doc, jobId, proposalInput, { via, origin } = {}) {
  const marker = aiMarkerSchema.parse({ via });
  const proposal = aiProposalSchema.parse(proposalInput);
  const objects = doc.getMap("objects");
  const boardMeta = doc.getMap("boardMeta");
  const markerKey = aiMarkerKey(jobId);

  if (boardMeta.has(markerKey)) {
    return { applied: 0, skipped: 0, createdIds: [], patchedIds: [], noop: true };
  }

  let applied = 0;
  let skipped = 0;
  let mutated = false;
  const createdIds = [];
  const patchedIds = [];

  doc.transact(() => {
    const applicablePatches = [];
    for (const patch of proposal.patches) {
      const target = objects.get(patch.id);
      if (!(target instanceof Y.Map) || target.get("deleted") === true) {
        skipped += 1;
        continue;
      }
      if (!matchesExpected(target, patch.expect)) {
        skipped += 1;
        continue;
      }
      applicablePatches.push(patch);
    }

    const createPlan = [];
    for (const create of proposal.creates) {
      if (objects.has(create.id)) {
        skipped += 1;
        continue;
      }
      if (
        proposal.kind === "cluster" &&
        create.type === "frame" &&
        !applicablePatches.some((patch) => patch.set.parentId === create.id)
      ) {
        skipped += 1;
        continue;
      }
      createPlan.push(create);
    }

    if (createPlan.length === 0 && applicablePatches.length === 0) {
      return;
    }

    mutated = true;
    boardMeta.set(markerKey, marker);
    for (const create of createPlan) {
      objects.set(create.id, boardObjectToYMap(create));
      createdIds.push(create.id);
      applied += 1;
    }
    for (const patch of applicablePatches) {
      const target = objects.get(patch.id);
      for (const [key, value] of Object.entries(patch.set)) {
        if (value !== undefined) {
          target.set(key, value);
        }
      }
      patchedIds.push(patch.id);
      applied += 1;
    }
  }, origin);

  return { applied, skipped, createdIds, patchedIds, noop: !mutated };
}

/**
 * Compensating gateway transaction for ADR-0004 revert: tombstones created
 * objects that still exist and are not tombstoned, and restores patch undo
 * values only where current values still equal the applied `set` values.
 */
export function revertProposalInDoc(doc, jobId, proposalInput, { origin, now = Date.now() } = {}) {
  const proposal = aiProposalSchema.parse(proposalInput);
  const objects = doc.getMap("objects");
  const tombstonedIds = [];
  const restoredPatchIds = [];

  doc.transact(() => {
    for (const id of proposal.created_object_ids) {
      const target = objects.get(id);
      if (!(target instanceof Y.Map) || target.get("deleted") === true) {
        continue;
      }
      target.set("deleted", true);
      target.set("deletedAt", now);
      tombstonedIds.push(id);
    }

    for (const patch of proposal.patches) {
      const target = objects.get(patch.id);
      if (!(target instanceof Y.Map) || target.get("deleted") === true) {
        continue;
      }
      if (!matchesSet(target, patch.set)) {
        continue;
      }
      for (const [key, value] of Object.entries(patch.undo)) {
        if (value === null || value === undefined) {
          target.delete(key);
        } else {
          target.set(key, value);
        }
      }
      restoredPatchIds.push(patch.id);
    }
  }, origin);

  return { tombstonedIds, restoredPatchIds };
}
