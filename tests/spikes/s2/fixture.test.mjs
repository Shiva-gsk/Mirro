import assert from "node:assert/strict";
import test from "node:test";
import { createBoardFixture } from "./fixture.mjs";

const OBJECT_TYPES = ["sticky", "rect", "ellipse", "text", "connector", "frame"];
const STYLE_KEYS = [
  "fill",
  "stroke",
  "strokeWidth",
  "fontSize",
  "fontFamily",
  "textColor",
  "cornerRadius",
  "endArrow",
];
const COLOR_NAMES = ["transparent", "black", "white", "gray", "red", "orange", "yellow", "green", "blue", "purple"];
const ANCHOR_NAMES = ["top", "right", "bottom", "left", "center"];
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const HEX_COLOR = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

function isColor(value) {
  return typeof value === "string" && (HEX_COLOR.test(value) || COLOR_NAMES.includes(value));
}

test("createBoardFixture returns 2000 deterministic mixed objects", () => {
  const first = createBoardFixture();
  const second = createBoardFixture();
  assert.equal(first.length, 2000);
  assert.deepEqual(first, second);
  assert.equal(first[0].id, "spike-0000");
  assert.equal(first[1999].id, "spike-1999");
  assert.equal(new Set(first.map((object) => object.id)).size, 2000);

  const counts = Object.fromEntries(OBJECT_TYPES.map((type) => [type, 0]));
  for (const object of first) {
    assert.ok(OBJECT_TYPES.includes(object.type), `unexpected type ${object.type}`);
    counts[object.type] += 1;
  }
  assert.deepEqual(counts, {
    frame: 50,
    sticky: 850,
    rect: 300,
    ellipse: 250,
    text: 250,
    connector: 300,
  });
});

test("createBoardFixture objects stay within board-schema bounds", () => {
  const objects = createBoardFixture();
  const ids = new Set(objects.map((object) => object.id));
  for (const [index, object] of objects.entries()) {
    assert.match(object.id, ID_PATTERN);
    assert.ok(Number.isFinite(object.x) && Math.abs(object.x) <= 1_000_000);
    assert.ok(Number.isFinite(object.y) && Math.abs(object.y) <= 1_000_000);
    assert.equal(typeof object.z, "number");
    assert.ok(Number.isFinite(object.z));
    assert.equal(object.z, index);
    assert.equal(typeof object.text, "string");
    assert.ok(object.text.length <= 20_000);

    if (object.type === "connector") {
      assert.ok(Number.isFinite(object.w) && Math.abs(object.w) <= 100_000);
      assert.ok(Number.isFinite(object.h) && Math.abs(object.h) <= 100_000);
      assert.ok(object.w !== 0 || object.h !== 0);
    } else {
      assert.ok(object.w > 0 && object.w <= 100_000);
      assert.ok(object.h > 0 && object.h <= 100_000);
    }

    assert.ok(object.style && typeof object.style === "object");
    for (const key of Object.keys(object.style)) {
      assert.ok(STYLE_KEYS.includes(key), `unknown style key ${key}`);
    }
    for (const key of ["fill", "stroke", "textColor"]) {
      if (object.style[key] !== undefined) {
        assert.ok(isColor(object.style[key]), `invalid color for ${key}`);
      }
    }
    if (object.style.strokeWidth !== undefined) {
      assert.ok(object.style.strokeWidth >= 0 && object.style.strokeWidth <= 100);
    }
    if (object.style.fontSize !== undefined) {
      assert.ok(object.style.fontSize >= 6 && object.style.fontSize <= 512);
    }
    if (object.style.fontFamily !== undefined) {
      assert.ok(object.style.fontFamily.length >= 1 && object.style.fontFamily.length <= 100);
    }
    if (object.style.cornerRadius !== undefined) {
      assert.ok(object.style.cornerRadius >= 0 && object.style.cornerRadius <= 10_000);
    }
    if (object.style.endArrow !== undefined) {
      assert.equal(typeof object.style.endArrow, "boolean");
    }
    if (object.parentId !== undefined) {
      assert.ok(ids.has(object.parentId), "parentId must reference a fixture object");
      assert.equal(objects.find((candidate) => candidate.id === object.parentId)?.type, "frame");
    }
    for (const key of ["sourceId", "targetId"]) {
      if (object[key] !== undefined) {
        assert.ok(ids.has(object[key]), `${key} must reference a fixture object`);
      }
    }
    for (const key of ["sourceAnchor", "targetAnchor"]) {
      if (object[key] !== undefined) {
        assert.ok(ANCHOR_NAMES.includes(object[key]), `invalid anchor ${object[key]}`);
      }
    }
  }
});

test("createBoardFixture supports smaller counts deterministically", () => {
  const objects = createBoardFixture(40);
  assert.equal(objects.length, 40);
  assert.equal(new Set(objects.map((object) => object.type)).size, 6);
  assert.deepEqual(objects, createBoardFixture(40));
  assert.equal(createBoardFixture(0).length, 0);
});
