import { createHash } from "node:crypto";
import { OBJECT_DEFAULTS, type BoardObject, type StrictBoardObjectDraft } from "@mirro/board-schema";
import type { AiProposal, AiProposalPatch } from "@mirro/contracts";
import type { AssistOutput, ClusterOutput, DiagramOutput, SummaryOutput } from "./provider.js";

export function deterministicId(jobId: string, name: string): string {
  const hex = createHash("sha256").update(`${jobId}:${name}`).digest("hex").slice(0, 24);
  return `ai_${hex}`;
}

const NODE_COLORS: Record<string, { fill: string; stroke: string }> = {
  client: { fill: "#e8f0fe", stroke: "#1a73e8" },
  service: { fill: "#f3e8fd", stroke: "#8430ce" },
  database: { fill: "#e6f4ea", stroke: "#1e8e3e" },
  queue: { fill: "#fef7e0", stroke: "#f9ab00" },
  cache: { fill: "#fce8e6", stroke: "#d93025" },
  external: { fill: "#f1f3f4", stroke: "#5f6368" },
  generic: { fill: "#ffffff", stroke: "#5f6368" },
};

export function buildClusterProposal(
  jobId: string,
  objects: BoardObject[],
  output: ClusterOutput,
): AiProposal {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const maxZ = objects.reduce((acc, o) => Math.max(acc, o.z), 0);

  const creates: StrictBoardObjectDraft[] = [];
  const patches: AiProposalPatch[] = [];

  let cursorX = 100;
  const startY = 100;
  const padding = 32;
  const gap = 24;

  output.clusters.forEach((cluster, cIdx) => {
    const members = cluster.note_ids
      .map((id) => byId.get(id))
      .filter((o): o is BoardObject => Boolean(o));
    if (members.length === 0) {
      return;
    }

    const frameId = deterministicId(jobId, `cluster-frame-${cIdx}`);
    const cols = Math.max(1, Math.ceil(Math.sqrt(members.length)));
    let col = 0;
    let row = 0;
    let rowMaxH = 0;
    let yOffset = startY + 48;
    let maxRowWidth = 0;

    for (const member of members) {
      const targetX = cursorX + padding + col * (member.w + gap);
      const targetY = yOffset;
      patches.push({
        id: member.id,
        set: { x: targetX, y: targetY, parentId: frameId },
        expect: { x: member.x, y: member.y, parentId: member.parentId ?? null },
        undo: { x: member.x, y: member.y, parentId: member.parentId ?? null },
      });
      rowMaxH = Math.max(rowMaxH, member.h);
      maxRowWidth = Math.max(maxRowWidth, targetX + member.w - cursorX);
      col += 1;
      if (col >= cols) {
        col = 0;
        row += 1;
        yOffset += rowMaxH + gap;
        rowMaxH = 0;
      }
    }

    const totalH = (row > 0 || col > 0 ? yOffset + rowMaxH - startY : 160) + padding;
    const totalW = Math.max(280, maxRowWidth + padding);

    creates.push({
      id: frameId,
      type: "frame",
      x: cursorX,
      y: startY,
      w: totalW,
      h: totalH,
      z: maxZ + cIdx + 1,
      text: cluster.label,
    });

    cursorX += totalW + 48;
  });

  return {
    kind: "cluster",
    version: 1,
    created_object_ids: creates.map((c) => c.id),
    creates,
    patches,
  };
}

export function buildDiagramProposal(
  jobId: string,
  objects: BoardObject[],
  output: DiagramOutput,
  anchor: { x: number; y: number } = { x: 100, y: 100 },
): AiProposal {
  const maxZ = objects.reduce((acc, o) => Math.max(acc, o.z), 0);
  const frameId = deterministicId(jobId, "diagram-frame");
  const nodeIds = new Map<string, string>();
  const creates: StrictBoardObjectDraft[] = [];

  const nodeW = 180;
  const nodeH = 72;
  const gapX = 64;
  const cols = Math.max(1, Math.min(4, output.nodes.length));
  const rows = Math.max(1, Math.ceil(output.nodes.length / cols));

  creates.push({
    id: frameId,
    type: "frame",
    x: anchor.x,
    y: anchor.y,
    w: Math.max(320, cols * (nodeW + gapX) + 32),
    h: Math.max(200, rows * (nodeH + 48) + 72),
    z: maxZ + 1,
    text: output.title,
  });

  output.nodes.forEach((node, idx) => {
    const id = deterministicId(jobId, `node-${node.key}`);
    nodeIds.set(node.key, id);
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const style = NODE_COLORS[node.kind] ?? NODE_COLORS.generic;
    creates.push({
      id,
      type: node.kind === "database" || node.kind === "queue" ? "ellipse" : "rect",
      x: anchor.x + 32 + col * (nodeW + gapX),
      y: anchor.y + 56 + row * (nodeH + 48),
      w: nodeW,
      h: nodeH,
      z: maxZ + idx + 2,
      text: node.label,
      ...(style ? { style } : {}),
      parentId: frameId,
    });
  });

  output.edges.forEach((edge, idx) => {
    const sourceId = nodeIds.get(edge.from);
    const targetId = nodeIds.get(edge.to);
    if (!sourceId || !targetId) {
      return;
    }
    creates.push({
      id: deterministicId(jobId, `edge-${idx}`),
      type: "connector",
      x: anchor.x,
      y: anchor.y,
      w: 100,
      h: 40,
      z: maxZ + output.nodes.length + idx + 2,
      text: edge.label,
      sourceId,
      targetId,
      sourceAnchor: "right",
      targetAnchor: "left",
    });
  });

  return {
    kind: "diagram",
    version: 1,
    created_object_ids: creates.map((c) => c.id),
    creates,
    patches: [],
  };
}

export function buildSummaryProposal(
  jobId: string,
  objects: BoardObject[],
  output: SummaryOutput,
): AiProposal {
  const maxZ = objects.reduce((acc, o) => Math.max(acc, o.z), 0);
  const maxX = objects.reduce((acc, o) => Math.max(acc, o.x + o.w), 100);
  const baseX = maxX + 60;
  const baseY = 100;

  const frameId = deterministicId(jobId, "summary-frame");
  const noteId = deterministicId(jobId, "summary-note");

  const lines = [
    output.summary,
    ...(output.themes.length > 0 ? ["", "Themes:", ...output.themes.map((t) => `• ${t}`)] : []),
    ...(output.action_items.length > 0
      ? ["", "Action items:", ...output.action_items.map((a) => `- [ ] ${a.text}`)]
      : []),
  ];

  const creates: StrictBoardObjectDraft[] = [
    {
      id: frameId,
      type: "frame",
      x: baseX,
      y: baseY,
      w: 360,
      h: 320,
      z: maxZ + 1,
      text: "Board Summary",
    },
    {
      id: noteId,
      type: "sticky",
      x: baseX + 20,
      y: baseY + 52,
      w: 320,
      h: 244,
      z: maxZ + 2,
      text: lines.join("\n"),
      parentId: frameId,
    },
  ];

  return {
    kind: "summary",
    version: 1,
    created_object_ids: creates.map((c) => c.id),
    creates,
    patches: [],
  };
}

export function buildAssistProposal(
  jobId: string,
  objects: BoardObject[],
  output: AssistOutput,
): AiProposal {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const maxZ = objects.reduce((acc, o) => Math.max(acc, o.z), 0);

  const keyToId = new Map<string, string>();
  output.creates.forEach((item, idx) => {
    const id = deterministicId(jobId, `assist-${item.key ?? idx}`);
    if (item.key) {
      keyToId.set(item.key, id);
    }
  });

  const creates: StrictBoardObjectDraft[] = output.creates.map((item, idx) => {
    const defaults = OBJECT_DEFAULTS[item.type];
    const id = item.key
      ? (keyToId.get(item.key) ?? deterministicId(jobId, `assist-${idx}`))
      : deterministicId(jobId, `assist-${idx}`);
    const parentId = item.parentKey
      ? keyToId.get(item.parentKey)
      : item.parentId && byId.has(item.parentId)
        ? item.parentId
        : undefined;
    const sourceId = item.sourceKey
      ? keyToId.get(item.sourceKey)
      : item.sourceId && byId.has(item.sourceId)
        ? item.sourceId
        : undefined;
    const targetId = item.targetKey
      ? keyToId.get(item.targetKey)
      : item.targetId && byId.has(item.targetId)
        ? item.targetId
        : undefined;

    return {
      id,
      type: item.type,
      x: item.x,
      y: item.y,
      w: item.w ?? defaults.w,
      h: item.h ?? defaults.h,
      z: maxZ + idx + 1,
      text: item.text,
      ...(item.style ? { style: item.style } : {}),
      ...(parentId ? { parentId } : {}),
      ...(sourceId ? { sourceId } : {}),
      ...(targetId ? { targetId } : {}),
      ...(sourceId ? { sourceAnchor: "center" as const } : {}),
      ...(targetId ? { targetAnchor: "center" as const } : {}),
    };
  });

  const patches: AiProposalPatch[] = [];
  const seenPatchIds = new Set<string>();

  for (const upd of output.updates) {
    const existing = byId.get(upd.id);
    if (!existing || seenPatchIds.has(upd.id)) {
      continue;
    }
    const set: Record<string, unknown> = {};
    const expect: Record<string, unknown> = {};
    const undo: Record<string, unknown> = {};

    for (const field of ["x", "y", "w", "h", "text", "style", "parentId", "sourceId", "targetId"] as const) {
      const nextVal = upd[field];
      if (nextVal === undefined) {
        continue;
      }
      if (nextVal === null) {
        continue;
      }
      set[field] = nextVal;
      const curVal = existing[field] ?? null;
      expect[field] = curVal;
      undo[field] = curVal;
    }
    if (Object.keys(set).length > 0) {
      seenPatchIds.add(upd.id);
      patches.push({
        id: upd.id,
        set: set as AiProposalPatch["set"],
        expect: expect as AiProposalPatch["expect"],
        undo: undo as AiProposalPatch["undo"],
      });
    }
  }

  for (const delId of output.delete_ids) {
    const existing = byId.get(delId);
    if (!existing || seenPatchIds.has(delId)) {
      continue;
    }
    seenPatchIds.add(delId);
    patches.push({
      id: delId,
      set: { deleted: true },
      expect: { deleted: existing.deleted ?? null },
      undo: { deleted: existing.deleted ?? null },
    });
  }

  return {
    kind: "critique",
    version: 1,
    created_object_ids: creates.map((c) => c.id),
    creates,
    patches,
  };
}
