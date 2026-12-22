import assert from "node:assert/strict";
import test from "node:test";
import { runPnpm } from "./helpers.mjs";

const expectedPackages = [
  "@mirro/backend",
  "@mirro/board-schema",
  "@mirro/contracts",
  "@mirro/crdt-client",
  "@mirro/eval-harness",
  "@mirro/web",
];

test("workspace discovers every scaffold package", () => {
  const output = runPnpm(["-r", "list", "--depth", "-1", "--json"]);
  const projects = JSON.parse(output);
  const names = projects.map((project) => project.name);

  for (const name of expectedPackages) {
    assert.ok(names.includes(name), `missing workspace package ${name}`);
  }
});
