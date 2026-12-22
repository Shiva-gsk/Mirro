import assert from "node:assert/strict";
import test from "node:test";
import { createBoardFixture } from "./fixture.mjs";
import { measureSnapshotSize } from "./snapshot-size.mjs";

test("measureSnapshotSize reports deterministic raw and gzip sizes for 2000 objects", () => {
  const fixture = createBoardFixture(2000);
  const first = measureSnapshotSize(fixture);
  const second = measureSnapshotSize(fixture);
  assert.equal(first.objectCount, 2000);
  assert.ok(first.rawBytes > 0);
  assert.ok(first.gzipBytes > 0);
  assert.ok(first.gzipBytes < first.rawBytes);
  assert.equal(first.gzipRatio, Math.round((first.gzipBytes / first.rawBytes) * 1000) / 1000);
  assert.match(first.stateHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(first, second);
});

test("measureSnapshotSize handles empty and small boards", () => {
  assert.equal(measureSnapshotSize([]).rawBytes > 0, true);
  const small = measureSnapshotSize(createBoardFixture(10));
  assert.equal(small.objectCount, 10);
  assert.ok(small.rawBytes < measureSnapshotSize(createBoardFixture(2000)).rawBytes);
});
