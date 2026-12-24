import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  rebuildShadowDoc,
  repairDocument,
  validateUpdateOnShadow,
  validateUpdateStage1,
} from "../src/realtime/validation.js";

const DEFAULT_LIMITS = {
  yjsUpdateLimitBytes: 1_048_576,
  yjsSyncStep2LimitBytes: 5_242_880,
};

function makeValidObject(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    type: "sticky",
    x: 100,
    y: 200,
    w: 200,
    h: 160,
    z: 1,
    text: "hello",
    ...overrides,
  };
}

function captureUpdate(doc: Y.Doc, fn: (doc: Y.Doc) => void): Uint8Array {
  let captured: Uint8Array | undefined;
  const listener = (update: Uint8Array) => {
    captured = update;
  };
  doc.on("update", listener);
  try {
    doc.transact(() => fn(doc));
  } finally {
    doc.off("update", listener);
  }
  if (!captured) {
    throw new Error("Expected Yjs update to be emitted");
  }
  return captured;
}

function setObjectInDoc(doc: Y.Doc, id: string, fields: Record<string, unknown>): void {
  const objects = doc.getMap("objects");
  let objMap = objects.get(id) as Y.Map<unknown> | undefined;
  if (!objMap) {
    objMap = new Y.Map<unknown>();
    objects.set(id, objMap);
  }
  for (const [key, value] of Object.entries(fields)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const nested = new Y.Map<unknown>();
      for (const [nestedKey, nestedValue] of Object.entries(value)) {
        nested.set(nestedKey, nestedValue);
      }
      objMap.set(key, nested);
    } else {
      objMap.set(key, value);
    }
  }
}

describe("realtime validation (Stage 1-3)", () => {
  it("accepts valid sticky updates in Stage 1 and Stage 2", () => {
    const liveDoc = new Y.Doc();
    const shadowDoc = rebuildShadowDoc(liveDoc);
    const clientDoc = new Y.Doc();

    const update = captureUpdate(clientDoc, (d) => {
      setObjectInDoc(d, "obj_12345678", makeValidObject("obj_12345678"));
    });

    expect(validateUpdateStage1(update, false, DEFAULT_LIMITS)).toEqual({ ok: true });
    expect(validateUpdateOnShadow(shadowDoc, liveDoc, update)).toEqual({ ok: true });
  });

  it("rejects oversized updates and disallowed content kinds in Stage 1", () => {
    const oversized = new Uint8Array(DEFAULT_LIMITS.yjsUpdateLimitBytes + 1);
    const sizeRes = validateUpdateStage1(oversized, false, DEFAULT_LIMITS);
    expect(sizeRes.ok).toBe(false);
    if (!sizeRes.ok) {
      expect(sizeRes.code).toBe(4400);
      expect(sizeRes.reason).toBe("rejected:update-too-large");
    }

    const doc = new Y.Doc();
    const textUpdate = captureUpdate(doc, (d) => {
      d.getText("bad").insert(0, "disallowed Y.Text");
    });
    const kindRes = validateUpdateStage1(textUpdate, false, DEFAULT_LIMITS);
    expect(kindRes.ok).toBe(false);
    if (!kindRes.ok) {
      expect(kindRes.code).toBe(4400);
      expect(kindRes.reason).toBe("rejected:disallowed-content");
    }

    const arrayUpdate = captureUpdate(doc, (d) => {
      d.getArray("badArr").insert(0, [1, 2, 3]);
    });
    const arrayRes = validateUpdateStage1(arrayUpdate, false, DEFAULT_LIMITS);
    expect(arrayRes.ok).toBe(false);
  });

  it("rejects invalid roots, unknown fields, id mismatch, and immutable type/createdAt in Stage 2", () => {
    const liveDoc = new Y.Doc();
    const clientDoc = new Y.Doc();

    // Seed initial object
    const initUpdate = captureUpdate(clientDoc, (d) => {
      setObjectInDoc(d, "obj_12345678", makeValidObject("obj_12345678", { createdAt: 1000 }));
    });
    Y.applyUpdate(liveDoc, initUpdate);

    // 1. Disallowed root
    let shadow = rebuildShadowDoc(liveDoc);
    const badRootDoc = new Y.Doc();
    const badRootUpdate = captureUpdate(badRootDoc, (d) => {
      d.getMap("rogueRoot").set("a", 1);
    });
    expect(validateUpdateOnShadow(shadow, liveDoc, badRootUpdate)).toMatchObject({
      ok: false,
      code: 4400,
    });

    // 2. ID mismatch
    shadow = rebuildShadowDoc(liveDoc);
    const badIdDoc = new Y.Doc();
    const badIdUpdate = captureUpdate(badIdDoc, (d) => {
      setObjectInDoc(d, "obj_99999999", makeValidObject("obj_other123"));
    });
    expect(validateUpdateOnShadow(shadow, liveDoc, badIdUpdate)).toMatchObject({
      ok: false,
      code: 4400,
    });

    // 3. Immutable type change on existing object
    shadow = rebuildShadowDoc(liveDoc);
    const mutateTypeUpdate = captureUpdate(clientDoc, (d) => {
      (d.getMap("objects").get("obj_12345678") as Y.Map<unknown>).set("type", "rect");
    });
    expect(validateUpdateOnShadow(shadow, liveDoc, mutateTypeUpdate)).toMatchObject({
      ok: false,
      code: 4400,
    });

    // 4. Unknown field on object
    const clientDoc2 = new Y.Doc();
    Y.applyUpdate(clientDoc2, Y.encodeStateAsUpdate(liveDoc));
    shadow = rebuildShadowDoc(liveDoc);
    const unknownFieldUpdate = captureUpdate(clientDoc2, (d) => {
      (d.getMap("objects").get("obj_12345678") as Y.Map<unknown>).set("evilField", 42);
    });
    expect(validateUpdateOnShadow(shadow, liveDoc, unknownFieldUpdate)).toMatchObject({
      ok: false,
      code: 4400,
    });
  });

  it("returns 4409 resync when update has missing dependencies", () => {
    const liveDoc = new Y.Doc();
    const shadow = rebuildShadowDoc(liveDoc);
    const clientDoc = new Y.Doc();

    // First update (not sent to server)
    captureUpdate(clientDoc, (d) => {
      setObjectInDoc(d, "obj_11111111", makeValidObject("obj_11111111"));
    });
    // Second update from same client depends on clock 0..N
    const secondUpdate = captureUpdate(clientDoc, (d) => {
      setObjectInDoc(d, "obj_22222222", makeValidObject("obj_22222222"));
    });

    const res = validateUpdateOnShadow(shadow, liveDoc, secondUpdate);
    expect(res).toEqual({ ok: false, code: 4409, reason: "resync" });
  });

  it("rejects modifying or deleting existing aiJob:* markers in boardMeta", () => {
    const liveDoc = new Y.Doc();
    const jobKey = "aiJob:00000000-0000-4000-8000-000000000001";
    const clientDoc = new Y.Doc();
    const init = captureUpdate(clientDoc, (d) => {
      d.getMap("boardMeta").set(jobKey, {
        via: "client",
        appliedAt: 1000,
        createdIds: [],
        patchedIds: [],
      });
    });
    Y.applyUpdate(liveDoc, init);

    const shadow = rebuildShadowDoc(liveDoc);
    const overwrite = captureUpdate(clientDoc, (d) => {
      d.getMap("boardMeta").set(jobKey, {
        via: "server",
        appliedAt: 2000,
        createdIds: [],
        patchedIds: [],
      });
    });
    expect(validateUpdateOnShadow(shadow, liveDoc, overwrite)).toMatchObject({
      ok: false,
      code: 4400,
    });
  });

  it("normalizes frame cycles, dangling references, and object overflow in Stage 3", () => {
    const doc = new Y.Doc();
    doc.transact(() => {
      setObjectInDoc(
        doc,
        "frame_aaaaaaaa",
        makeValidObject("frame_aaaaaaaa", { type: "frame", parentId: "frame_bbbbbbbb", createdAt: 1 }),
      );
      setObjectInDoc(
        doc,
        "frame_bbbbbbbb",
        makeValidObject("frame_bbbbbbbb", { type: "frame", parentId: "frame_aaaaaaaa", createdAt: 2 }),
      );
      setObjectInDoc(
        doc,
        "sticky_ccccccc",
        makeValidObject("sticky_ccccccc", { parentId: "missing_frame", createdAt: 3 }),
      );
    });

    const { repairs, update } = repairDocument(doc, 2);
    expect(repairs.length).toBeGreaterThan(0);
    expect(update).not.toBeNull();

    const objects = doc.getMap("objects");
    const frameA = (objects.get("frame_aaaaaaaa") as Y.Map<unknown>).toJSON();
    const frameB = (objects.get("frame_bbbbbbbb") as Y.Map<unknown>).toJSON();
    const stickyC = (objects.get("sticky_ccccccc") as Y.Map<unknown>).toJSON();
    expect(frameA.parentId).toBeUndefined();
    expect(frameB.parentId).toBe("frame_aaaaaaaa");
    expect(stickyC.deleted).toBe(true);
  });
});
