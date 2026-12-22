import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { root } from "./helpers.mjs";

function documentedKeys(markdown) {
  const sections = {
    backend: markdown.slice(markdown.indexOf("## Backend"), markdown.indexOf("## Web")),
    web: markdown.slice(markdown.indexOf("## Web"), markdown.indexOf("## `vercel.json`")),
  };

  return Object.values(sections).flatMap((section) =>
    [...section.matchAll(/^\|\s*`([A-Z0-9_]+)`/gm)].map((match) => match[1]),
  );
}

function exampleKeys(contents) {
  return [...contents.matchAll(/^([A-Z0-9_]+)=/gm)].map((match) => match[1]);
}

test(".env.example contains every key documented in docs/env.md", () => {
  const documented = documentedKeys(readFileSync(path.join(root, "docs/env.md"), "utf8"));
  const example = readFileSync(path.join(root, ".env.example"), "utf8");
  const keys = new Set(exampleKeys(example));

  assert.ok(documented.length > 0, "env.md should document at least one variable");

  for (const key of documented) {
    assert.ok(keys.has(key), `.env.example is missing ${key}`);
  }
});

test(".env.example contains no real secrets", () => {
  const example = readFileSync(path.join(root, ".env.example"), "utf8");

  assert.doesNotMatch(example, /sk-[A-Za-z0-9]{10,}/);
  assert.doesNotMatch(example, /-----BEGIN [A-Z ]+-----/);
  assert.match(example, /^AI_API_KEY=\s*$/m);
  assert.match(example, /^DATABASE_URL=\s*$/m);
});
