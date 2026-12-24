import * as Y from "yjs";
import type { AiApplyResult, AiMarker, AiProposal } from "@mirro/contracts";

function writeObj(objectsMap: Y.Map<unknown>, obj: Record<string, unknown>, id: string): void {
  const yObj = new Y.Map<unknown>();
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      yObj.set(k, v);
    }
  }
  objectsMap.set(id, yObj);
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

  // Apply patches first so cluster frames know whether any member moved
  for (const patch of proposal.patches) {
    const yObj = objectsMap.get(patch.id);
    if (!(yObj instanceof Y.Map) || yObj.get("deleted") === true) {
      skipped += 1;
      continue;
    }

    let stale = false;
    for (const [field, expected] of Object.entries(patch.expect)) {
      const current = yObj.has(field) ? yObj.get(field) : null;
      if (current !== expected) {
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
    if (!(yObj instanceof Y.Map) || yObj.get("deleted") === true) {
      continue;
    }
    // Check current values match applied `set` (ADR-0004 rev 5)
    let untouched = true;
    for (const [field, appliedVal] of Object.entries(patch.set)) {
      const currentVal = yObj.has(field) ? yObj.get(field) : null;
      if (currentVal !== appliedVal) {
        untouched = false;
        break;
      }
    }
    if (!untouched) {
      continue;
    }
    for (const [field, prevVal] of Object.entries(patch.undo)) {
      if (prevVal === null || prevVal === undefined) {
        yObj.delete(field);
      } else {
        yObj.set(field, prevVal);
      }
    }
    mutated = true;
  }

  return mutated;
}
