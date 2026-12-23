import { describe, expect, it } from "vitest";
import {
  boardObjectCreateSchema,
  boardObjectDraftSchema,
  boardObjectPatchSchema,
  strictBoardObjectDraftSchema,
} from "../src/index.js";

const id = "note_12345678";

describe("boardObjectDraftSchema", () => {
  it("requires an explicit valid id and applies create defaults", () => {
    const parsed = boardObjectDraftSchema.parse({ id, type: "rect" });

    expect(parsed).toMatchObject({ id, type: "rect", x: 0, y: 0, w: 160, h: 100, text: "" });
  });

  it("rejects a missing or malformed id", () => {
    expect(boardObjectDraftSchema.safeParse({ type: "sticky" }).success).toBe(false);
    expect(boardObjectDraftSchema.safeParse({ id: "short", type: "sticky" }).success).toBe(false);
  });

  it("accepts an optional z and strips read-only/unknown fields", () => {
    const parsed = boardObjectDraftSchema.parse({
      id,
      type: "sticky",
      z: 4.5,
      deleted: true,
      createdAt: 100,
      createdBy: "user",
      extra: "x",
    });

    expect(parsed.z).toBe(4.5);
    expect(parsed).not.toHaveProperty("deleted");
    expect(parsed).not.toHaveProperty("createdAt");
    expect(parsed).not.toHaveProperty("createdBy");
    expect(parsed).not.toHaveProperty("extra");
  });
});

describe("strictBoardObjectDraftSchema", () => {
  it("applies create defaults while rejecting unknown top-level and style keys", () => {
    const parsed = strictBoardObjectDraftSchema.parse({ id, type: "sticky" });

    expect(parsed).toMatchObject({ id, type: "sticky", x: 0, y: 0, w: 200, h: 120, text: "" });
    expect(strictBoardObjectDraftSchema.safeParse({ id, type: "sticky", extra: 1 }).success).toBe(false);
    expect(
      strictBoardObjectDraftSchema.safeParse({ id, type: "sticky", style: { madeUp: 1 } }).success,
    ).toBe(false);
    expect(
      strictBoardObjectDraftSchema.safeParse({ id, type: "sticky", style: { fill: "yellow" } }).success,
    ).toBe(true);
  });

  it("preserves an optional deterministic createdAt and rejects non-finite values", () => {
    const parsed = strictBoardObjectDraftSchema.parse({
      id,
      type: "sticky",
      createdAt: 1_700_000_000_000,
    });

    expect(parsed.createdAt).toBe(1_700_000_000_000);
    expect(strictBoardObjectDraftSchema.safeParse({ id, type: "sticky", createdAt: "now" }).success).toBe(
      false,
    );
    expect(
      strictBoardObjectDraftSchema.safeParse({ id, type: "sticky", createdAt: Number.NaN }).success,
    ).toBe(false);
  });
});

describe("boardObjectPatchSchema", () => {
  it("accepts every mutable allowlisted field", () => {
    const parsed = boardObjectPatchSchema.parse({
      x: 1,
      y: 2,
      w: 30,
      h: 40,
      z: 7,
      text: "edited",
      style: { fill: "green", endArrow: true },
      parentId: "frame_1234",
      sourceId: "note_12345678",
      targetId: "note_87654321",
      sourceAnchor: "right",
      targetAnchor: "left",
    });

    expect(parsed).toMatchObject({
      x: 1,
      y: 2,
      w: 30,
      h: 40,
      z: 7,
      text: "edited",
      style: { fill: "green", endArrow: true },
      parentId: "frame_1234",
      sourceId: "note_12345678",
      targetId: "note_87654321",
      sourceAnchor: "right",
      targetAnchor: "left",
    });
  });

  it("strips immutable and unknown fields but keeps mutable ones", () => {
    const parsed = boardObjectPatchSchema.parse({
      id: "note_99999999",
      type: "frame",
      createdBy: "attacker",
      createdAt: 1,
      deleted: true,
      bogus: true,
      x: 12,
    });

    expect(parsed).toEqual({ x: 12 });
  });

  it("rejects empty patches and patches containing only stripped fields", () => {
    expect(boardObjectPatchSchema.safeParse({}).success).toBe(false);
    expect(boardObjectPatchSchema.safeParse({ id: "note_99999999", type: "rect" }).success).toBe(false);
    expect(boardObjectPatchSchema.safeParse({ unknown: 1 }).success).toBe(false);
  });

  it("allows negative w/h at schema level for connectors but rejects values beyond the size range", () => {
    expect(boardObjectPatchSchema.safeParse({ w: -250, h: 0 }).success).toBe(true);
    expect(boardObjectPatchSchema.safeParse({ w: 100_001 }).success).toBe(false);
    expect(boardObjectPatchSchema.safeParse({ h: -100_001 }).success).toBe(false);
  });

  it("strips unknown style keys and rejects invalid known style values", () => {
    const parsed = boardObjectPatchSchema.parse({ style: { fill: "#112233", madeUp: 1 } });

    expect(parsed).toEqual({ style: { fill: "#112233" } });
    expect(boardObjectPatchSchema.safeParse({ style: { fill: "url(x)" } }).success).toBe(false);
  });

  it("rejects out-of-range coordinates, oversized text, and malformed references", () => {
    expect(boardObjectPatchSchema.safeParse({ x: -1_000_001 }).success).toBe(false);
    expect(boardObjectPatchSchema.safeParse({ text: "a".repeat(20_001) }).success).toBe(false);
    expect(boardObjectPatchSchema.safeParse({ parentId: "bad id" }).success).toBe(false);
    expect(boardObjectPatchSchema.safeParse({ targetAnchor: "middle" }).success).toBe(false);
  });

  it("accepts a zero-width text patch on optional fields", () => {
    expect(boardObjectPatchSchema.safeParse({ text: "" }).success).toBe(true);
    expect(boardObjectCreateSchema.safeParse({ type: "text", text: "" }).success).toBe(true);
  });
});
