/**
 * Deterministic 2,000-object mixed board fixture for the S2 render spike.
 * Values stay inside packages/board-schema bounds; spike-only, not production seed data.
 */

const TYPE_PATTERN = [
  "frame",
  ...Array(17).fill("sticky"),
  ...Array(6).fill("rect"),
  ...Array(5).fill("ellipse"),
  ...Array(5).fill("text"),
  ...Array(6).fill("connector"),
].flat();

const FILLS = [
  "#FFE066",
  "#FFD6A5",
  "#CAFFBF",
  "#9BF6FF",
  "#A0C4FF",
  "#BDB2FF",
  "#FFC6FF",
  "#FDFFB6",
];
const STROKES = ["#334155", "#475569", "#1E293B", "#64748B"];
const TEXT_COLORS = ["#0F172A", "#1F2937", "#334155"];
const ANCHORS = ["top", "right", "bottom", "left", "center"];

function mulberry32(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(list, value) {
  return list[Math.floor(value * list.length) % list.length];
}

function idFor(index) {
  return `spike-${String(index).padStart(4, "0")}`;
}

function dimensions(type, random) {
  switch (type) {
    case "sticky":
      return { w: 200, h: 120 };
    case "rect":
      return { w: 160, h: 100 };
    case "ellipse":
      return { w: 160, h: 100 };
    case "text":
      return { w: 200, h: 40 };
    case "frame":
      return { w: 420, h: 280 };
    case "connector":
      return {
        w: 80 + Math.round(random() * 80),
        h: -60 + Math.round(random() * 120),
      };
    default:
      throw new Error(`Unknown object type: ${type}`);
  }
}

function styleFor(type, random) {
  const stroke = pick(STROKES, random());
  switch (type) {
    case "sticky":
      return {
        fill: pick(FILLS, random()),
        stroke,
        strokeWidth: 1,
        textColor: pick(TEXT_COLORS, random()),
        fontSize: 16,
        fontFamily: "Inter",
        cornerRadius: 8,
      };
    case "rect":
      return {
        fill: pick(FILLS, random()),
        stroke,
        strokeWidth: 2,
        cornerRadius: 4,
      };
    case "ellipse":
      return {
        fill: pick(FILLS, random()),
        stroke,
        strokeWidth: 2,
      };
    case "text":
      return {
        textColor: pick(TEXT_COLORS, random()),
        fontSize: 18,
        fontFamily: "Inter",
      };
    case "frame":
      return {
        fill: "#F8FAFC",
        stroke,
        strokeWidth: 2,
        cornerRadius: 12,
        textColor: "#334155",
        fontSize: 20,
        fontFamily: "Inter",
      };
    case "connector":
      return {
        stroke,
        strokeWidth: 2,
        endArrow: true,
      };
    default:
      throw new Error(`Unknown object type: ${type}`);
  }
}

function textFor(type, index) {
  if (type === "sticky") {
    return index % 5 === 0
      ? `Sticky note ${index}: capture the idea, add a second line of detail`
      : `Sticky note ${index}`;
  }
  if (type === "text") return `Text block ${index}`;
  if (type === "frame") return `Frame ${index}`;
  return "";
}

export function createBoardFixture(count = 2000) {
  if (!Number.isInteger(count) || count < 0) {
    throw new Error("count must be a non-negative integer");
  }
  const cols = 50;
  const cellWidth = 260;
  const cellHeight = 180;
  const objects = [];

  for (let index = 0; index < count; index += 1) {
    const type = TYPE_PATTERN[index % TYPE_PATTERN.length];
    const random = mulberry32(index + 1);
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x = col * cellWidth + 20 + Math.round((random() - 0.5) * 20);
    const y = row * cellHeight + 20 + Math.round((random() - 0.5) * 20);
    const { w, h } = dimensions(type, random);
    const object = {
      id: idFor(index),
      type,
      x,
      y,
      w,
      h,
      z: index,
      text: textFor(type, index),
      style: styleFor(type, random),
      createdAt: 1_700_000_000_000 + index,
      createdBy: "spike-user",
    };
    if (type === "connector" && count > 2) {
      const sourceIndex = (index + 1) % count;
      const targetIndex = (index + 2) % count;
      object.sourceId = idFor(sourceIndex);
      object.targetId = idFor(targetIndex);
      object.sourceAnchor = pick(ANCHORS, random());
      object.targetAnchor = pick(ANCHORS, random());
    }
    objects.push(object);
  }

  // Give some frame-contained objects a parentId referencing a live frame in the fixture.
  const frameIndices = objects
    .map((object, index) => (object.type === "frame" ? index : -1))
    .filter((index) => index >= 0);
  if (frameIndices.length > 0) {
    for (const [index, object] of objects.entries()) {
      if (object.type === "frame" || object.type === "connector") continue;
      if (index % 7 !== 0) continue;
      const frameIndex = frameIndices[Math.floor(index / 40) % frameIndices.length];
      if (frameIndex !== undefined) {
        object.parentId = idFor(frameIndex);
      }
    }
  }

  return objects;
}
