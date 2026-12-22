import { describe, expect, it } from "vitest";
import {
  BOARD_LIMITS,
  BOARD_OBJECT_TYPES,
  COLOR_NAMES,
  OBJECT_DEFAULTS,
  boardObjectCreateSchema,
  boardObjectSchema,
  colorSchema,
  objectIdSchema,
  strictBoardObjectSchema,
  styleSchema,
} from "../src/index.js";

const id = "obj_12345678";

function canonicalObject(overrides: Record<string, unknown> = {}) {
  return {
    id,
    type: "sticky",
    x: 10,
    y: 20,
    w: 200,
    h: 120,
    z: 1,
    text: "hello",
    ...overrides,
  };
}

describe("board object constants", () => {
  it("lists the six object types and the documented default sizes", () => {
    expect(BOARD_OBJECT_TYPES).toEqual(["sticky", "rect", "ellipse", "text", "connector", "frame"]);
    expect(OBJECT_DEFAULTS).toEqual({
      sticky: { w: 200, h: 120 },
      rect: { w: 160, h: 100 },
      ellipse: { w: 160, h: 100 },
      text: { w: 200, h: 40 },
      connector: { w: 100, h: 0 },
      frame: { w: 400, h: 300 },
    });
  });

  it("exposes the documented limits and a named color allowlist", () => {
    expect(BOARD_LIMITS.maxObjects).toBe(10_000);
    expect(BOARD_LIMITS.maxBatch).toBe(200);
    expect(BOARD_LIMITS.maxTextLength).toBe(20_000);
    expect(BOARD_LIMITS.maxCoordinate).toBe(1_000_000);
    expect(BOARD_LIMITS.maxSize).toBe(100_000);
    expect(BOARD_LIMITS.maxParentWalk).toBe(64);
    expect(COLOR_NAMES).toContain("transparent");
    expect(COLOR_NAMES).toContain("yellow");
  });
});

describe("boardObjectCreateSchema defaults", () => {
  it.each([
    ["sticky", 200, 120],
    ["rect", 160, 100],
    ["ellipse", 160, 100],
    ["text", 200, 40],
    ["frame", 400, 300],
    ["connector", 100, 0],
  ])("fills defaults for %s", (type, w, h) => {
    const parsed = boardObjectCreateSchema.parse({ type });

    expect(parsed).toMatchObject({ type, x: 0, y: 0, w, h, text: "" });
  });

  it("strips unknown and read-only fields on create", () => {
    const parsed = boardObjectCreateSchema.parse({
      type: "sticky",
      x: 5,
      id: "client_made_id",
      z: 50,
      deleted: true,
      bogus: "nope",
    });

    expect(parsed).not.toHaveProperty("id");
    expect(parsed).not.toHaveProperty("z");
    expect(parsed).not.toHaveProperty("deleted");
    expect(parsed).not.toHaveProperty("bogus");
    expect(parsed.x).toBe(5);
  });

  it("keeps valid optional fields and strips unknown style keys", () => {
    const parsed = boardObjectCreateSchema.parse({
      type: "sticky",
      text: "note",
      style: { fill: "#FFEE88", fontSize: 16, madeUp: 1 },
      parentId: "frame_1234",
      sourceAnchor: "left",
    });

    expect(parsed.text).toBe("note");
    expect(parsed.style).toEqual({ fill: "#FFEE88", fontSize: 16 });
    expect(parsed.parentId).toBe("frame_1234");
    expect(parsed.sourceAnchor).toBe("left");
  });
});

describe("boardObjectCreateSchema validation", () => {
  it("rejects unknown object types", () => {
    expect(boardObjectCreateSchema.safeParse({ type: "triangle" }).success).toBe(false);
  });

  it.each([
    ["x out of range", { type: "sticky", x: 1_000_001 }],
    ["y out of range", { type: "sticky", y: -1_000_001 }],
    ["NaN coordinate", { type: "sticky", x: Number.NaN }],
    ["infinite size", { type: "sticky", w: Number.POSITIVE_INFINITY }],
    ["zero non-connector width", { type: "sticky", w: 0 }],
    ["negative non-connector height", { type: "rect", h: -1 }],
    ["oversized non-connector width", { type: "frame", w: 100_001 }],
    ["connector width beyond delta range", { type: "connector", w: 100_001 }],
    ["connector height beyond delta range", { type: "connector", h: -100_001 }],
    ["text too long", { type: "sticky", text: "a".repeat(20_001) }],
    ["unknown style fill", { type: "sticky", style: { fill: "url(javascript:alert(1))" } }],
    ["strokeWidth out of range", { type: "sticky", style: { strokeWidth: 101 } }],
    ["fontSize too small", { type: "sticky", style: { fontSize: 5 } }],
    ["bad parentId", { type: "sticky", parentId: "short" }],
    ["bad sourceAnchor", { type: "connector", sourceAnchor: "middle" }],
  ])("rejects %s", (_label, input) => {
    expect(boardObjectCreateSchema.safeParse(input).success).toBe(false);
  });

  it("accepts signed connector dimensions, including zero and negative deltas", () => {
    const parsed = boardObjectCreateSchema.parse({ type: "connector", w: -320, h: 0 });

    expect(parsed.w).toBe(-320);
    expect(parsed.h).toBe(0);
  });

  it("accepts text at the documented limit", () => {
    expect(boardObjectCreateSchema.safeParse({ type: "sticky", text: "a".repeat(20_000) }).success).toBe(
      true,
    );
  });

  it("accepts 6-digit and 8-digit hex colors and named colors", () => {
    for (const fill of ["#ffaa00", "#FFAA00CC", "yellow", "transparent"]) {
      expect(colorSchema.safeParse(fill).success).toBe(true);
    }
  });

  it("rejects 3-digit hex and alpha-less 4/5 digit colors", () => {
    for (const fill of ["#fff", "#ffff", "#fffff", "#gggggg"]) {
      expect(colorSchema.safeParse(fill).success).toBe(false);
    }
  });
});

describe("canonical board object schema", () => {
  it("parses a complete canonical object and strips unknown fields", () => {
    const parsed = boardObjectSchema.parse(
      canonicalObject({ style: { fill: "#FFAA00", bogus: true }, extra: 1 }),
    );

    expect(parsed).toEqual({
      id,
      type: "sticky",
      x: 10,
      y: 20,
      w: 200,
      h: 120,
      z: 1,
      text: "hello",
      style: { fill: "#FFAA00" },
    });
  });

  it("requires id, type, x, y, w, h, z and text", () => {
    for (const key of ["id", "type", "x", "y", "w", "h", "z", "text"]) {
      const candidate: Record<string, unknown> = canonicalObject();
      delete candidate[key];
      expect(boardObjectSchema.safeParse(candidate).success, `missing ${key}`).toBe(false);
    }
  });

  it("rejects non-finite numbers and out-of-range values", () => {
    expect(boardObjectSchema.safeParse(canonicalObject({ z: Number.NaN })).success).toBe(false);
    expect(boardObjectSchema.safeParse(canonicalObject({ x: -1_000_001 })).success).toBe(false);
    expect(boardObjectSchema.safeParse(canonicalObject({ w: 0 })).success).toBe(false);
  });

  it("allows negative connector w/h but rejects them for other types", () => {
    expect(boardObjectSchema.safeParse(canonicalObject({ type: "connector", w: -10, h: 0 })).success).toBe(
      true,
    );
    expect(boardObjectSchema.safeParse(canonicalObject({ type: "rect", w: -10 })).success).toBe(false);
  });

  it("strict schema rejects unknown top-level and style keys", () => {
    expect(strictBoardObjectSchema.safeParse(canonicalObject({ extra: 1 })).success).toBe(false);
    expect(
      strictBoardObjectSchema.safeParse(canonicalObject({ style: { fill: "#FFFFFF", madeUp: 1 } })).success,
    ).toBe(false);
    expect(strictBoardObjectSchema.safeParse(canonicalObject({ style: { fill: "#FFFFFF" } })).success).toBe(
      true,
    );
  });

  it("strip schema rejects invalid known style values", () => {
    expect(styleSchema.safeParse({ fill: "#FFFFFF", endArrow: true }).success).toBe(true);
    expect(styleSchema.safeParse({ fill: "not-a-color" }).success).toBe(false);
  });

  it("validates object IDs with the documented pattern", () => {
    expect(objectIdSchema.safeParse("obj_12345678").success).toBe(true);
    expect(objectIdSchema.safeParse("obj-1234").success).toBe(true);
    expect(objectIdSchema.safeParse("short").success).toBe(false);
    expect(objectIdSchema.safeParse("has space 123").success).toBe(false);
    expect(objectIdSchema.safeParse("a".repeat(65)).success).toBe(false);
  });
});
