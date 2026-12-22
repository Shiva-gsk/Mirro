import { describe, expect, it } from "vitest";
import { safeRead } from "../src/index.js";

function raw(overrides: Record<string, unknown> = {}) {
  return {
    id: "obj_12345678",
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

describe("safeRead", () => {
  it("never throws on hostile input shapes", () => {
    const hostileGet = {
      get id(): string {
        throw new Error("boom");
      },
    };

    for (const input of [null, undefined, 42, "text", true, {}, [], [null, 1, "x", [], hostileGet]]) {
      expect(() => safeRead(input)).not.toThrow();
    }
    expect(safeRead(null)).toEqual([]);
    expect(safeRead("nope")).toEqual([]);
  });

  it("accepts an array or a record keyed by object id", () => {
    expect(safeRead([raw()])).toHaveLength(1);

    const fromRecord = safeRead({ obj_12345678: raw() });

    expect(fromRecord).toHaveLength(1);
    expect(fromRecord[0]?.id).toBe("obj_12345678");
  });

  it("skips invalid, duplicate, unknown-type and non-finite objects", () => {
    const result = safeRead([
      "garbage",
      raw({ id: "short" }),
      raw({ id: "dup_12345678", type: "triangle" }),
      raw({ id: "nan_12345678", x: Number.NaN }),
      raw({ id: "inf_12345678", h: Number.POSITIVE_INFINITY }),
      raw({ id: "okay_12345678", text: "first" }),
      raw({ id: "okay_12345678", text: "second" }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: "okay_12345678", text: "first" });
  });

  it("clamps numeric fields into documented ranges", () => {
    const [nonConnector] = safeRead([
      raw({ x: 5_000_000, y: -5_000_000, w: 0, h: 250_000, z: 3 }),
    ]);
    expect(nonConnector).toMatchObject({ x: 1_000_000, y: -1_000_000, w: 1, h: 100_000, z: 3 });

    const [connector] = safeRead([
      raw({ id: "conn_12345678", type: "connector", w: -250_000, h: 250_000 }),
    ]);
    expect(connector).toMatchObject({ w: -100_000, h: 100_000 });
  });

  it("normalizes text and drops invalid style keys and values", () => {
    const [object] = safeRead([
      raw({
        text: 123,
        style: {
          fill: "#AABBCC",
          stroke: "url(javascript:alert(1))",
          fontSize: 9999,
          endArrow: true,
          madeUp: "x",
        },
      }),
    ]);

    expect(object?.text).toBe("");
    expect(object?.style).toEqual({ fill: "#AABBCC", endArrow: true });

    const [long] = safeRead([raw({ text: "a".repeat(25_000) })]);
    expect(long?.text).toHaveLength(20_000);

    const [badStyle] = safeRead([raw({ style: "not-an-object" })]);
    expect(badStyle).not.toHaveProperty("style");
  });

  it("clears dangling, invalid-format, non-frame-parent and self references", () => {
    const result = safeRead([
      raw({ id: "note_12345678", parentId: "missingframe", sourceId: "bad id", targetId: "note_12345678" }),
      raw({ id: "rect_12345678", type: "rect", parentId: "note_12345678" }),
      raw({ id: "frame_12345678", type: "frame" }),
      raw({ id: "child_12345678", parentId: "frame_12345678", sourceId: "frame_12345678" }),
    ]);

    const byId = Object.fromEntries(result.map((item) => [item.id, item]));
    expect(byId.note_12345678).not.toHaveProperty("parentId");
    expect(byId.note_12345678).not.toHaveProperty("sourceId");
    expect(byId.note_12345678).not.toHaveProperty("targetId");
    expect(byId.rect_12345678).not.toHaveProperty("parentId");
    expect(byId.child_12345678?.parentId).toBe("frame_12345678");
    expect(byId.child_12345678?.sourceId).toBe("frame_12345678");
  });

  it("breaks frame cycles deterministically by clearing the smallest id", () => {
    const cycle = [
      raw({ id: "frame_bbbb2222", type: "frame", parentId: "frame_aaaa1111" }),
      raw({ id: "frame_aaaa1111", type: "frame", parentId: "frame_bbbb2222" }),
    ];

    const forward = safeRead(cycle);
    const reversed = safeRead([...cycle].reverse());

    const forwardById = Object.fromEntries(forward.map((item) => [item.id, item]));
    const reversedById = Object.fromEntries(reversed.map((item) => [item.id, item]));

    expect(forwardById.frame_aaaa1111).not.toHaveProperty("parentId");
    expect(forwardById.frame_bbbb2222?.parentId).toBe("frame_aaaa1111");
    expect(reversedById.frame_aaaa1111).not.toHaveProperty("parentId");
    expect(reversedById.frame_bbbb2222?.parentId).toBe("frame_aaaa1111");
  });

  it("breaks self-parent cycles", () => {
    const [frame] = safeRead([raw({ id: "frame_self1234", type: "frame", parentId: "frame_self1234" })]);
    expect(frame).not.toHaveProperty("parentId");
  });

  it("excludes tombstoned objects unless includeDeleted is true", () => {
    const tombstones = [
      raw({ id: "dead_12345678", deleted: true, deletedAt: 50 }),
      raw({ id: "live_12345678" }),
    ];

    expect(safeRead(tombstones).map((item) => item.id)).toEqual(["live_12345678"]);
    expect(safeRead(tombstones, { includeDeleted: true }).map((item) => item.id)).toEqual([
      "dead_12345678",
      "live_12345678",
    ]);
  });

  it("returns deterministic z-then-id ordering", () => {
    const result = safeRead([
      raw({ id: "obj_cccc3333", z: 2 }),
      raw({ id: "obj_bbbb2222", z: 1 }),
      raw({ id: "obj_aaaa1111", z: 1 }),
    ]);

    expect(result.map((item) => item.id)).toEqual(["obj_aaaa1111", "obj_bbbb2222", "obj_cccc3333"]);
  });
});
