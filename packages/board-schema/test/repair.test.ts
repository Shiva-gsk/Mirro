import { describe, expect, it } from "vitest";
import { repairBoard } from "../src/index.js";

function frame(id: string, overrides: Record<string, unknown> = {}) {
  return { id, type: "frame", x: 0, y: 0, w: 400, h: 300, z: 1, text: "", ...overrides };
}

function live(id: string, overrides: Record<string, unknown> = {}) {
  return { id, type: "sticky", x: 0, y: 0, w: 200, h: 120, z: 1, text: "", ...overrides };
}

describe("repairBoard", () => {
  it("clears parentId pointing at a missing, tombstoned or non-frame object", () => {
    const result = repairBoard([
      frame("frame_live111", {}),
      frame("frame_dead222", { deleted: true }),
      live("note_live333"),
      live("note_orphan1", { parentId: "frame_missing" }),
      live("note_orphan2", { parentId: "frame_dead222" }),
      live("note_orphan3", { parentId: "note_live333" }),
      live("note_child11", { parentId: "frame_live111" }),
    ]);

    const byId = Object.fromEntries(result.objects.map((object) => [object.id, object]));

    expect(byId.note_orphan1).not.toHaveProperty("parentId");
    expect(byId.note_orphan2).not.toHaveProperty("parentId");
    expect(byId.note_orphan3).not.toHaveProperty("parentId");
    expect(byId.note_child11?.parentId).toBe("frame_live111");

    for (const objectId of ["note_orphan1", "note_orphan2", "note_orphan3"]) {
      expect(result.repairs).toContainEqual({
        reason: "parent_not_frame",
        objectId,
        field: "parentId",
      });
    }
  });

  it("clears dangling connector sourceId/targetId references and keeps live ones", () => {
    const result = repairBoard([
      live("note_a1111111"),
      live("note_b2222222"),
      live("note_edge1111", {
        type: "connector",
        sourceId: "note_a1111111",
        targetId: "note_missing",
      }),
      live("note_edge2222", { type: "connector", sourceId: "note_missing", targetId: "note_b2222222" }),
    ]);

    const byId = Object.fromEntries(result.objects.map((object) => [object.id, object]));

    expect(byId.note_edge1111?.sourceId).toBe("note_a1111111");
    expect(byId.note_edge1111).not.toHaveProperty("targetId");
    expect(byId.note_edge2222).not.toHaveProperty("sourceId");
    expect(byId.note_edge2222?.targetId).toBe("note_b2222222");
    expect(result.repairs).toEqual(
      expect.arrayContaining([
        { reason: "dangling_reference", objectId: "note_edge1111", field: "targetId" },
        { reason: "dangling_reference", objectId: "note_edge2222", field: "sourceId" },
      ]),
    );
  });

  it("breaks frame cycles by clearing parentId on the smallest id in the cycle", () => {
    const cycle = [
      frame("frame_cccc3333", { parentId: "frame_bbbb2222" }),
      frame("frame_aaaa1111", { parentId: "frame_cccc3333" }),
      frame("frame_bbbb2222", { parentId: "frame_aaaa1111" }),
      frame("frame_root4444"),
      frame("frame_child555", { parentId: "frame_root4444" }),
    ];

    const forward = repairBoard(cycle);
    const backward = repairBoard([...cycle].reverse());

    const forwardById = Object.fromEntries(forward.objects.map((object) => [object.id, object]));
    expect(forwardById.frame_aaaa1111).not.toHaveProperty("parentId");
    expect(forwardById.frame_bbbb2222?.parentId).toBe("frame_aaaa1111");
    expect(forwardById.frame_cccc3333?.parentId).toBe("frame_bbbb2222");
    expect(forwardById.frame_child555?.parentId).toBe("frame_root4444");
    expect(forward.repairs).toContainEqual({
      reason: "frame_cycle",
      objectId: "frame_aaaa1111",
      field: "parentId",
    });

    expect(backward.objects).toEqual(forward.objects);
    expect(backward.repairs).toEqual(forward.repairs);
  });

  it("breaks self-parent cycles", () => {
    const result = repairBoard([frame("frame_self1234", { parentId: "frame_self1234" })]);

    expect(result.objects[0]).not.toHaveProperty("parentId");
    expect(result.repairs).toContainEqual({
      reason: "frame_cycle",
      objectId: "frame_self1234",
      field: "parentId",
    });
  });

  it("cuts parent chains deeper than the walk limit deterministically", () => {
    const chain = [
      frame("frame_11111111"),
      frame("frame_22222222", { parentId: "frame_11111111" }),
      frame("frame_33333333", { parentId: "frame_22222222" }),
      frame("frame_44444444", { parentId: "frame_33333333" }),
      frame("frame_55555555", { parentId: "frame_44444444" }),
    ];

    const result = repairBoard(chain, { walkLimit: 3 });
    const byId = Object.fromEntries(result.objects.map((object) => [object.id, object]));

    expect(byId.frame_44444444?.parentId).toBe("frame_33333333");
    expect(byId.frame_55555555).not.toHaveProperty("parentId");
    expect(result.repairs).toContainEqual({
      reason: "frame_cycle",
      objectId: "frame_55555555",
      field: "parentId",
    });
  });

  it("tombstones the newest live objects over the cap without setting a wall-clock deletedAt", () => {
    const objects = [
      live("obj_aaaa1111", { createdAt: 100 }),
      live("obj_bbbb2222", { createdAt: 100 }),
      live("obj_cccc3333", { createdAt: 50 }),
      live("obj_dddd4444", { createdAt: 200, deleted: true }),
    ];

    const result = repairBoard(objects, { maxObjects: 2 });
    const byId = Object.fromEntries(result.objects.map((object) => [object.id, object]));

    expect(byId.obj_bbbb2222?.deleted).toBe(true);
    expect(byId.obj_bbbb2222).not.toHaveProperty("deletedAt");
    expect(byId.obj_aaaa1111?.deleted).toBeUndefined();
    expect(byId.obj_cccc3333?.deleted).toBeUndefined();
    expect(byId.obj_dddd4444?.deleted).toBe(true);
    expect(result.repairs).toEqual([
      { reason: "object_overflow", objectId: "obj_bbbb2222" },
    ]);
  });

  it("tombstones multiple newest objects deterministically when far over the cap", () => {
    const objects = [
      live("obj_11111111", { createdAt: 10 }),
      live("obj_22222222", { createdAt: 20 }),
      live("obj_33333333", { createdAt: 30 }),
      live("obj_44444444", { createdAt: 40 }),
    ];

    const result = repairBoard(objects, { maxObjects: 1 });
    const liveIds = result.objects.filter((object) => object.deleted !== true).map((object) => object.id);

    expect(liveIds).toEqual(["obj_11111111"]);
    expect(result.repairs.map((repair) => repair.objectId)).toEqual(["obj_22222222", "obj_33333333", "obj_44444444"]);
  });

  it("is idempotent and returns no repairs on a clean board", () => {
    const dirty = [
      frame("frame_aaaa1111", { parentId: "frame_bbbb2222" }),
      frame("frame_bbbb2222", { parentId: "frame_aaaa1111" }),
      live("note_orphan1", { parentId: "frame_missing" }),
    ];

    const first = repairBoard(dirty);
    const second = repairBoard(first.objects);

    expect(second.repairs).toEqual([]);
    expect(second.objects).toEqual(first.objects);
  });

  it("preserves tombstones and ignores invalid entries that safeRead would skip", () => {
    const result = repairBoard([
      live("note_dead1234", { deleted: true, deletedAt: 123 }),
      { id: "bad id", type: "sticky" },
      null,
      live("note_live1234"),
    ]);

    expect(result.repairs).toEqual([]);
    expect(result.objects.map((object) => object.id)).toEqual(["note_dead1234", "note_live1234"]);
  });

  it("keeps overflow results canonical and idempotent when dropped frames own children", () => {
    const result = repairBoard(
      [
        frame("frame_old1111", { createdAt: 3 }),
        live("note_child11", { createdAt: 1, parentId: "frame_old1111", sourceId: "frame_old1111" }),
        live("note_newer11", { createdAt: 2 }),
      ],
      { maxObjects: 2 },
    );
    const byId = Object.fromEntries(result.objects.map((object) => [object.id, object]));

    expect(byId.frame_old1111?.deleted).toBe(true);
    expect(byId.note_child11).not.toHaveProperty("parentId");
    expect(byId.note_child11).not.toHaveProperty("sourceId");
    expect(result.repairs).toEqual(
      expect.arrayContaining([
        { reason: "object_overflow", objectId: "frame_old1111" },
        { reason: "parent_not_frame", objectId: "note_child11", field: "parentId" },
        { reason: "dangling_reference", objectId: "note_child11", field: "sourceId" },
      ]),
    );

    const second = repairBoard(result.objects, { maxObjects: 2 });
    expect(second.repairs).toEqual([]);
    expect(second.objects).toEqual(result.objects);
  });

  it("order is deterministic (z then id)", () => {
    const result = repairBoard([
      live("obj_cccc3333", { z: 2 }),
      live("obj_bbbb2222", { z: 1 }),
      live("obj_aaaa1111", { z: 1 }),
    ]);

    expect(result.objects.map((object) => object.id)).toEqual(["obj_aaaa1111", "obj_bbbb2222", "obj_cccc3333"]);
  });
});
