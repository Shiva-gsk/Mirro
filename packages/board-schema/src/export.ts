import type { BoardObject } from "./object.js";
import { safeRead } from "./safe-read.js";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function objectsToSvg(rawObjects: readonly BoardObject[]): string {
  const objects = safeRead(rawObjects, { includeDeleted: false });
  if (objects.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"></svg>`;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const obj of objects) {
    minX = Math.min(minX, obj.x);
    minY = Math.min(minY, obj.y);
    maxX = Math.max(maxX, obj.x + Math.max(1, obj.w));
    maxY = Math.max(maxY, obj.y + Math.max(1, obj.h));
  }

  const pad = 32;
  const vx = Math.floor(minX - pad);
  const vy = Math.floor(minY - pad);
  const vw = Math.max(200, Math.ceil(maxX - minX + pad * 2));
  const vh = Math.max(200, Math.ceil(maxY - minY + pad * 2));

  const byId = new Map(objects.map((o) => [o.id, o]));
  const parts: string[] = [];

  for (const obj of objects) {
    if (obj.type === "connector") {
      const src = obj.sourceId ? byId.get(obj.sourceId) : undefined;
      const tgt = obj.targetId ? byId.get(obj.targetId) : undefined;
      const x1 = src ? src.x + src.w / 2 : obj.x;
      const y1 = src ? src.y + src.h / 2 : obj.y;
      const x2 = tgt ? tgt.x + tgt.w / 2 : obj.x + obj.w;
      const y2 = tgt ? tgt.y + tgt.h / 2 : obj.y + obj.h;
      const stroke = escapeXml(obj.style?.stroke ?? "#334155");
      parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="2" />`);
      continue;
    }

    const fill = escapeXml(
      obj.style?.fill ??
        (obj.type === "sticky"
          ? "#fef08a"
          : obj.type === "rect"
            ? "#dbeafe"
            : obj.type === "ellipse"
              ? "#dcfce7"
              : obj.type === "frame"
                ? "#f1f5f9"
                : "none"),
    );
    const stroke = escapeXml(obj.style?.stroke ?? (obj.type === "text" ? "none" : "#475569"));
    if (obj.type === "ellipse") {
      parts.push(
        `<ellipse cx="${obj.x + obj.w / 2}" cy="${obj.y + obj.h / 2}" rx="${obj.w / 2}" ry="${obj.h / 2}" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />`,
      );
    } else {
      parts.push(
        `<rect x="${obj.x}" y="${obj.y}" width="${obj.w}" height="${obj.h}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />`,
      );
    }
    if (obj.text.trim().length > 0) {
      parts.push(
        `<text x="${obj.x + 10}" y="${obj.y + 24}" font-family="sans-serif" font-size="14" fill="#0f172a">${escapeXml(obj.text)}</text>`,
      );
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}" viewBox="${vx} ${vy} ${vw} ${vh}">${parts.join("")}</svg>`;
}

export interface BoardTemplateSpec {
  id: "retro" | "user_journey";
  name: string;
  objects: Array<Omit<BoardObject, "id" | "z"> & { key: string; parentKey?: string }>;
}

export const BOARD_TEMPLATES: Record<"retro" | "user_journey", BoardTemplateSpec> = {
  retro: {
    id: "retro",
    name: "Retrospective",
    objects: [
      { key: "f1", type: "frame", x: 60, y: 80, w: 280, h: 420, text: "Went Well" },
      { key: "s1", type: "sticky", x: 84, y: 140, w: 220, h: 140, text: "Add wins here", parentKey: "f1" },
      { key: "f2", type: "frame", x: 380, y: 80, w: 280, h: 420, text: "To Improve" },
      { key: "s2", type: "sticky", x: 404, y: 140, w: 220, h: 140, text: "Add friction points", parentKey: "f2" },
      { key: "f3", type: "frame", x: 700, y: 80, w: 280, h: 420, text: "Action Items" },
      { key: "s3", type: "sticky", x: 724, y: 140, w: 220, h: 140, text: "Next steps", parentKey: "f3" },
    ],
  },
  user_journey: {
    id: "user_journey",
    name: "User Journey",
    objects: [
      { key: "f1", type: "frame", x: 60, y: 80, w: 240, h: 360, text: "1. Discover" },
      { key: "s1", type: "sticky", x: 80, y: 140, w: 200, h: 120, text: "User finds product", parentKey: "f1" },
      { key: "f2", type: "frame", x: 330, y: 80, w: 240, h: 360, text: "2. Onboard" },
      { key: "s2", type: "sticky", x: 350, y: 140, w: 200, h: 120, text: "First value moment", parentKey: "f2" },
      { key: "f3", type: "frame", x: 600, y: 80, w: 240, h: 360, text: "3. Retain" },
      { key: "s3", type: "sticky", x: 620, y: 140, w: 200, h: 120, text: "Regular workflow", parentKey: "f3" },
    ],
  },
};
