import { deepStrictEqual, ok, strictEqual } from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build as viteBuild } from "vite";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(HERE, "web");
const MARKERS = ["__mirro", "board-objects", "eval-mode-badge", "Evaluation mode"];
const SECRET_SENTINEL = "s5-secret-sentinel-do-not-ship";

function readOutput(dir) {
  const files = [];
  const chunks = [];
  function walk(current, prefix) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full, relative);
      else {
        files.push(relative);
        chunks.push(readFileSync(full, "utf8"));
      }
    }
  }
  walk(dir, "");
  return { files, text: chunks.join("\n") };
}

function variantOutDir(evalFlag) {
  return path.join(
    os.tmpdir(),
    `mirro-s5-web-${process.pid}-${evalFlag ? "eval" : "normal"}-${Date.now()}`,
  );
}

async function buildVariant(evalFlag, outDir) {
  const previous = {
    VITE_EVAL_MODE: process.env.VITE_EVAL_MODE,
    VITE_REALTIME_URL: process.env.VITE_REALTIME_URL,
    VITE_API_BASE: process.env.VITE_API_BASE,
    S5_WS_TOKEN: process.env.S5_WS_TOKEN,
  };
  process.env.VITE_EVAL_MODE = evalFlag ? "true" : "false";
  process.env.VITE_REALTIME_URL = "wss://mirro.fly.dev/realtime";
  process.env.VITE_API_BASE = "";
  process.env.S5_WS_TOKEN = SECRET_SENTINEL;
  try {
    await viteBuild({
      root: WEB_DIR,
      configFile: false,
      logLevel: "warn",
      build: {
        outDir,
        emptyOutDir: true,
        target: "es2022",
      },
    });
    return readOutput(outDir);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("hello web builds keep eval markers and secrets separated from the normal bundle", async () => {
  const normalOutDir = variantOutDir(false);
  const evalOutDir = variantOutDir(true);
  try {
    const normal = await buildVariant(false, normalOutDir);
    const evalBuild = await buildVariant(true, evalOutDir);
    for (const marker of MARKERS) {
      ok(!normal.text.includes(marker), `normal build leaked eval marker: ${marker}`);
      ok(evalBuild.text.includes(marker), `eval build is missing marker: ${marker}`);
    }
    ok(evalBuild.text.includes("wss://mirro.fly.dev/realtime"));
    for (const build of [normal, evalBuild]) {
      ok(!build.text.includes(SECRET_SENTINEL), "secret sentinel leaked into web bundle");
      ok(!build.text.includes("DATABASE_URL"), "database env name leaked into web bundle");
      ok(!build.text.includes("OPENROUTER"), "AI provider name leaked into web bundle");
    }
  } finally {
    rmSync(normalOutDir, { recursive: true, force: true });
    rmSync(evalOutDir, { recursive: true, force: true });
  }
});

test("Vercel config rewrites API to Fly, sets CSP connect-src and never proxies WebSocket via Vercel", () => {
  const config = JSON.parse(readFileSync(path.join(WEB_DIR, "vercel.json"), "utf8"));
  const rewrites = config.rewrites ?? [];
  const apiRewrite = rewrites.find((entry) => entry.source === "/api/:path*");
  strictEqual(apiRewrite?.destination, "https://mirro.fly.dev/api/:path*");
  ok(
    rewrites.some(
      (entry) => entry.destination === "/index.html" && !entry.source.startsWith("/api"),
    ),
  );

  const headers = (config.headers ?? []).flatMap((entry) => entry.headers ?? []);
  const csp = headers.find((header) => header.key === "Content-Security-Policy")?.value ?? "";
  ok(csp.includes("connect-src 'self' https://mirro.fly.dev wss://mirro.fly.dev"), csp);
  ok(!csp.includes("ws://") && !csp.includes("http://"), "CSP must not allow insecure origins");
  ok(!JSON.stringify(config).includes("/realtime"), "Vercel config must not attempt to proxy WebSocket");

  const html = readFileSync(path.join(WEB_DIR, "index.html"), "utf8");
  ok(html.includes("<script type=\"module\" src=\"/src/main.js\"></script>"));
});

test("hello web source uses VITE_REALTIME_URL and never derives realtime from location.host", () => {
  const source = readFileSync(path.join(WEB_DIR, "src", "main.js"), "utf8");
  ok(source.includes("import.meta.env.VITE_REALTIME_URL"));
  ok(!source.includes("location.host"));
  ok(!source.includes("location.hostname"));
  deepStrictEqual(source.match(/location\.host/g) ?? [], []);
});
