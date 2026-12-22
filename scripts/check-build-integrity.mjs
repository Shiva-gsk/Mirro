import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDir = path.join(root, "apps", "web");
const markers = ["__mirro", "board-objects", "evalHooks", "Evaluation mode"];

const variants = [
  {
    name: "normal",
    flag: "false",
    expectMarkers: false,
    outDir: path.join(webDir, "dist", "integrity-off"),
  },
  {
    name: "eval",
    flag: "true",
    expectMarkers: true,
    outDir: path.join(webDir, "dist", "integrity-on"),
  },
];

function pnpmInvocation(args) {
  if (process.env.npm_execpath) {
    return { command: process.execPath, args: [process.env.npm_execpath, ...args] };
  }
  if (process.platform === "win32") {
    return {
      command: process.env.ComSpec ?? "cmd.exe",
      args: ["/d", "/s", "/c", `pnpm ${args.join(" ")}`],
    };
  }
  return { command: "pnpm", args };
}

function runPnpm(args, env) {
  const invocation = pnpmInvocation(args);
  const result = spawnSync(invocation.command, invocation.args, {
    cwd: root,
    env,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(
      `pnpm ${args.join(" ")} failed (${result.status})\n${result.stdout ?? ""}\n${result.stderr ?? ""}`,
    );
  }
}

function readOutput(dir) {
  const chunks = [];
  const files = [];

  function walk(current, prefix) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full, relative);
      } else {
        files.push(relative);
        chunks.push(relative, readFileSync(full).toString("utf8"));
      }
    }
  }

  walk(dir, "");
  return { files, text: chunks.join("\n") };
}

for (const variant of variants) {
  rmSync(variant.outDir, { recursive: true, force: true });
}

let failed = false;
try {
  for (const variant of variants) {
    const relativeOutDir = path.relative(webDir, variant.outDir).split(path.sep).join("/");
    runPnpm(
      [
        "--filter",
        "@mirro/web",
        "exec",
        "vite",
        "build",
        "--outDir",
        relativeOutDir,
        "--emptyOutDir",
      ],
      { ...process.env, NODE_ENV: "production", VITE_EVAL_MODE: variant.flag },
    );

    const { files, text } = readOutput(variant.outDir);
    for (const marker of markers) {
      const present = text.includes(marker);
      if (variant.expectMarkers) {
        assert.ok(present, `${variant.name} build is missing eval marker: ${marker}`);
      } else {
        assert.ok(!present, `${variant.name} build leaked eval marker: ${marker}`);
      }
    }
    const jsFiles = files.filter((file) => file.endsWith(".js")).length;
    console.log(`${variant.name} build ok (${files.length} files, ${jsFiles} js)`);
  }
} catch (error) {
  failed = true;
  console.error(error.message);
} finally {
  for (const variant of variants) {
    rmSync(variant.outDir, { recursive: true, force: true });
  }
}

if (failed) {
  process.exitCode = 1;
}
