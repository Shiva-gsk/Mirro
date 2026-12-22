import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { root } from "./helpers.mjs";

test("CI workflow runs the scaffold quality gates with least privilege", () => {
  const workflow = readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");

  assert.match(workflow, /permissions:\s*\n\s+contents:\s*read/);

  for (const command of [
    "pnpm install --frozen-lockfile",
    "pnpm lint",
    "pnpm typecheck",
    "pnpm test",
    "pnpm build",
  ]) {
    assert.ok(workflow.includes(command), `CI workflow is missing: ${command}`);
  }
});
