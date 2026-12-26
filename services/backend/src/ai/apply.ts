import * as Y from "yjs";
import type { AiApplyResult, AiMarker, AiProposal } from "@mirro/contracts";

function writeStyle(yObj: Y.Map<unknown>, style: Record<string, unknown>): void {
  let styleMap = yObj.get("style");
  if (!(styleMap instanceof Y.Map)) {
    styleMap = new Y.Map<unknown>();
    yObj.set("style", styleMap);
  }
  const st = styleMap as Y.Map<unknown>;
  for (const [k, v] of Object.entries(style)) {
    if (v === undefined) {
      st.delete(k);
    } else {
      st.set(k, v);
    }
  }
}

function writeObj(objectsMap: Y.Map<unknown>, obj: Record<string, unknown>, id: string): void {
  const yObj = new Y.Map<unknown>();
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) {
      continue;
    }
    if (k === "style" && typeof v === "object" && v !== null) {
      writeStyle(yObj, v as Record<string, unknown>);
    } else {
      yObj.set(k, v);
    }
  }
  objectsMap.set(id, yObj);
}

function readComparableField(yObj: Y.Map<unknown>, field: string): unknown {
  if (!yObj.has(field)) {
    return null;
  }
  const val = yObj.get(field);
  return val instanceof Y.Map ? val.toJSON() : val;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

export function applyProposalToDoc(
  doc: Y.Doc,
  jobId: string,
  proposal: AiProposal,
  via: "client" | "server",
): { noop: boolean; result: AiApplyResult; marker: AiMarker | null } {
  const boardMeta = doc.getMap("boardMeta");
  const markerKey = `aiJob:${jobId}`;
  if (boardMeta.has(markerKey)) {
    return {
      noop: true,
      result: { applied: 0, skipped: 0 },
      marker: boardMeta.get(markerKey) as AiMarker,
    };
  }

  const objectsMap = doc.getMap("objects");
  const appliedFrameIds = new Set<string>();
  let applied = 0;
  let skipped = 0;

  for (const patch of proposal.patches) {
    const yObj = objectsMap.get(patch.id);
    if (!(yObj instanceof Y.Map) || yObj.get("deleted") === true) {
      skipped += 1;
      continue;
    }

    let stale = false;
    for (const [field, expected] of Object.entries(patch.expect)) {
      const current = readComparableField(yObj, field);
      if (!valuesEqual(current, expected)) {
        stale = true;
        break;
      }
    }
    if (stale) {
      skipped += 1;
      continue;
    }

    for (const [field, nextVal] of Object.entries(patch.set)) {
      if (nextVal === null || nextVal === undefined) {
        yObj.delete(field);
      } else if (field === "style" && typeof nextVal === "object") {
        writeStyle(yObj, nextVal as Record<string, unknown>);
      } else if (field === "deleted" && nextVal === true) {
        yObj.set("deleted", true);
        yObj.set("deletedAt", Date.now());
      } else {
        yObj.set(field, nextVal);
      }
    }
    if (typeof patch.set.parentId === "string") {
      appliedFrameIds.add(patch.set.parentId);
    }
    applied += 1;
  }

  for (const item of proposal.creates) {
    if (
      proposal.kind === "cluster" &&
      item.type === "frame" &&
      !appliedFrameIds.has(item.id)
    ) {
      skipped += 1;
      continue;
    }
    if (objectsMap.has(item.id)) {
      skipped += 1;
      continue;
    }
    writeObj(objectsMap, { ...item, createdAt: item.createdAt ?? Date.now() }, item.id);
    applied += 1;
  }

  if (applied === 0) {
    return { noop: true, result: { applied: 0, skipped }, marker: null };
  }

  const marker: AiMarker = { via };
  boardMeta.set(markerKey, marker);

  return { noop: false, result: { applied, skipped }, marker };
}

export function revertProposalInDoc(
  doc: Y.Doc,
  jobId: string,
  proposal: AiProposal,
): boolean {
  const boardMeta = doc.getMap("boardMeta");
  const marker = boardMeta.get(`aiJob:${jobId}`) as AiMarker | undefined;
  if (!marker) {
    return false;
  }

  const objectsMap = doc.getMap("objects");
  let mutated = false;
  const now = Date.now();

  for (const id of proposal.created_object_ids) {
    const yObj = objectsMap.get(id);
    if (yObj instanceof Y.Map && yObj.get("deleted") !== true) {
      yObj.set("deleted", true);
      yObj.set("deletedAt", now);
      mutated = true;
    }
  }

  for (const patch of proposal.patches) {
    const yObj = objectsMap.get(patch.id);
    if (!(yObj instanceof Y.Map)) {
      continue;
    }
    if (yObj.get("deleted") === true && patch.set.deleted !== true) {
      continue;
    }
    let untouched = true;
    for (const [field, appliedVal] of Object.entries(patch.set)) {
      const currentVal = readComparableField(yObj, field);
      if (!valuesEqual(currentVal, appliedVal)) {
        untouched = false;
        break;
      }
    }
    if (!untouched) {
      continue;
    }
    for (const [field, prevVal] of Object.entries(patch.undo)) {
      if (field === "deleted" && (prevVal === null || prevVal === undefined || prevVal === false)) {
        yObj.delete("deleted");
        yObj.delete("deletedAt");
      } else if (prevVal === null || prevVal === undefined) {
        yObj.delete(field);
      } else if (field === "style" && typeof prevVal === "object") {
        writeStyle(yObj, prevVal as Record<string, unknown>);
      } else {
        yObj.set(field, prevVal);
      }
    }
    mutated = true;
  }

  return mutated;
}
