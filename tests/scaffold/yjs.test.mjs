import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { root } from "./helpers.mjs";

test("yjs is pinned once through the root override", () => {
  const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(manifest.pnpm?.overrides?.yjs, "13.6.33", "root pnpm.overrides.yjs must pin 13.6.33");

  const lockfile = readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8");
  const versions = [...new Set([...lockfile.matchAll(/yjs@(\d+\.\d+\.\d+)/g)].map((match) => match[1]))];

  assert.deepEqual(versions, ["13.6.33"], "the lockfile must resolve exactly one yjs version");
});
