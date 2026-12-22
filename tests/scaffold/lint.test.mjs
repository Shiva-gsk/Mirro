import assert from "node:assert/strict";
import test from "node:test";
import { runPnpm } from "./helpers.mjs";

const typeOnlyFixture = 'import { Doc } from "yjs";\nexport type MyDoc = Doc;\n';

test("lint enforces type-only imports for type-only usage", () => {
  let failure;

  try {
    runPnpm(["exec", "eslint", "--stdin", "--stdin-filename", "packages/crdt-client/src/fixture.ts"], {
      input: typeOnlyFixture,
    });
  } catch (error) {
    failure = error;
  }

  assert.ok(failure, "eslint must reject a type-only import written as a value import");
  assert.match(`${failure.stdout ?? ""}${failure.stderr ?? ""}`, /consistent-type-imports/);
});

test("workspace lint passes", () => {
  runPnpm(["lint"]);
});
