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

test("CI applies migrations to an empty PostgreSQL service", () => {
  const workflow = readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");

  assert.match(workflow, /image:\s*postgres:16/);
  assert.ok(workflow.includes("pnpm db:migrate"));
  assert.ok(workflow.includes("pnpm test:migrations"));
  assert.ok(workflow.includes("TEST_DATABASE_URL"));
});

test("CI runs the eval build-integrity check", () => {
  const workflow = readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");

  assert.match(workflow, /build-integrity:/);
  assert.ok(workflow.includes("pnpm test:build-integrity"));
});
