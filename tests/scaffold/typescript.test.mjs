import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { root, runPnpm } from "./helpers.mjs";

const requiredStrictFlags = [
  "strict",
  "noUncheckedIndexedAccess",
  "exactOptionalPropertyTypes",
  "noImplicitOverride",
  "noFallthroughCasesInSwitch",
  "noUnusedLocals",
  "noUnusedParameters",
];

test("base TypeScript config enables the strict safety flags", () => {
  const config = JSON.parse(readFileSync(path.join(root, "tsconfig.base.json"), "utf8"));

  for (const flag of requiredStrictFlags) {
    assert.equal(config.compilerOptions[flag], true, `tsconfig.base.json must set ${flag}`);
  }
});

test("workspace typecheck passes with the strict config", () => {
  const output = runPnpm(["typecheck"]);
  assert.match(output, /Scope: \d+ of \d+ workspace projects/);
});
