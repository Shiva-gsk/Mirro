import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { build as viteBuild } from "vite";
import { createBoardFixture } from "./fixture.mjs";
import { measureSnapshotSize } from "./snapshot-size.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, "dist");
const RUNS = 3;
const FRAMES = 180;
const MODES = ["react-konva", "imperative-konva"];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function mean(values) {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

async function buildPages() {
  await viteBuild({
    root: HERE,
    configFile: false,
    logLevel: "warn",
    esbuild: { jsx: "automatic" },
    build: {
      outDir: DIST,
      emptyOutDir: true,
      target: "es2022",
      chunkSizeWarningLimit: 5000,
      rollupOptions: {
        input: {
          react: path.join(HERE, "react.html"),
          konva: path.join(HERE, "konva.html"),
        },
      },
    },
  });
}

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = createServer(async (request, response) => {
      try {
        const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
        const pathname = decodeURIComponent(requestUrl.pathname);
        if (pathname === "/favicon.ico") {
          response.writeHead(204).end();
          return;
        }
        const relative = pathname === "/" ? "react.html" : pathname.replace(/^\/+/, "");
        const filePath = path.resolve(DIST, relative);
        const relativeToDist = path.relative(DIST, filePath);
        if (relativeToDist.startsWith("..") || path.isAbsolute(relativeToDist)) {
          response.writeHead(403).end("forbidden");
          return;
        }
        const fileStat = await stat(filePath);
        if (!fileStat.isFile()) {
          response.writeHead(404).end("not found");
          return;
        }
        response.writeHead(200, {
          "Content-Type": MIME_TYPES[path.extname(filePath)] ?? "application/octet-stream",
          "Content-Length": fileStat.size,
          "Cache-Control": "no-store",
        });
        if (request.method === "HEAD") {
          response.end();
          return;
        }
        createReadStream(filePath).pipe(response);
      } catch {
        response.writeHead(404).end("not found");
      }
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}` });
    });
  });
}

function findBrowserExecutable() {
  const override = process.env.CHROME_PATH ?? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (override && existsSync(override)) return override;
  try {
    const managed = chromium.executablePath();
    if (managed && existsSync(managed)) return managed;
  } catch {
    // Fall through to system browser candidates.
  }
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        ]
      : process.platform === "darwin"
        ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
        : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return candidates.find((candidate) => existsSync(candidate));
}

async function collectMemory(context, page) {
  const session = await context.newCDPSession(page);
  try {
    await session.send("Performance.enable");
    await session.send("HeapProfiler.enable");
    await session.send("HeapProfiler.collectGarbage");
    const { metrics } = await session.send("Performance.getMetrics");
    const values = Object.fromEntries(metrics.map((metric) => [metric.name, metric.value]));
    return {
      jsHeapUsedBytes: Math.round(values.JSHeapUsedSize ?? 0),
      jsHeapTotalBytes: Math.round(values.JSHeapTotalSize ?? 0),
      nodes: Math.round(values.Nodes ?? 0),
    };
  } finally {
    await session.detach();
  }
}

async function runOnce(browser, baseUrl, mode, run) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(`console: ${message.text()}`);
  });

  try {
    const pageName = mode === "react-konva" ? "react.html" : "konva.html";
    await page.goto(`${baseUrl}/${pageName}`, { waitUntil: "load", timeout: 120_000 });
    await page.waitForFunction(() => Boolean(window.__spike), null, { timeout: 120_000 });
    const cold = await page.evaluate(() => window.__spike.ready);
    const meta = await page.evaluate(() => ({
      userAgent: navigator.userAgent,
      hardwareConcurrency: navigator.hardwareConcurrency,
      devicePixelRatio: window.devicePixelRatio,
    }));
    const memory = await collectMemory(context, page);
    const pan = await page.evaluate(() => window.__spike.runPan());

    if (pageErrors.length > 0) {
      throw new Error(`${mode} run ${run} page errors: ${pageErrors.join("; ")}`);
    }
    if (cold.objectCount !== 2000 || cold.nodeCount <= 0) {
      throw new Error(`${mode} run ${run} rendered ${cold.objectCount} objects`);
    }
    if (pan.frames !== FRAMES || pan.frameIntervalMs.count !== FRAMES || pan.drawMs.count !== FRAMES) {
      throw new Error(`${mode} run ${run} produced unexpected pan samples`);
    }
    for (const value of [cold.navToReadyMs, cold.fixtureMs, cold.mountMs, pan.fps]) {
      if (!Number.isFinite(value) || value <= 0) {
        throw new Error(`${mode} run ${run} produced non-finite timing`);
      }
    }
    return { mode, run, meta, cold, memory, pan };
  } finally {
    await context.close();
  }
}

function summarizeMetric(runs, select) {
  const values = runs.map(select);
  return {
    mean: round(mean(values)),
    min: round(Math.min(...values)),
    max: round(Math.max(...values)),
  };
}

function summarizeMode(mode, runs) {
  return {
    mode,
    runs,
    summary: {
      navToReadyMs: summarizeMetric(runs, (run) => run.cold.navToReadyMs),
      fixtureMs: summarizeMetric(runs, (run) => run.cold.fixtureMs),
      mountMs: summarizeMetric(runs, (run) => run.cold.mountMs),
      drawMsMean: summarizeMetric(runs, (run) => run.pan.drawMs.mean),
      drawMsP95: summarizeMetric(runs, (run) => run.pan.drawMs.p95),
      drawMsMax: summarizeMetric(runs, (run) => run.pan.drawMs.max),
      frameIntervalMsMean: summarizeMetric(runs, (run) => run.pan.frameIntervalMs.mean),
      frameIntervalMsP95: summarizeMetric(runs, (run) => run.pan.frameIntervalMs.p95),
      frameIntervalMsMax: summarizeMetric(runs, (run) => run.pan.frameIntervalMs.max),
      droppedFramesOver16_7: summarizeMetric(runs, (run) => run.pan.droppedFrames.over16_7),
      droppedFramesOver33_4: summarizeMetric(runs, (run) => run.pan.droppedFrames.over33_4),
      fps: summarizeMetric(runs, (run) => run.pan.fps),
      jsHeapUsedBytes: summarizeMetric(runs, (run) => run.memory.jsHeapUsedBytes),
      jsHeapTotalBytes: summarizeMetric(runs, (run) => run.memory.jsHeapTotalBytes),
      nodes: summarizeMetric(runs, (run) => run.memory.nodes),
    },
  };
}

function decide(results) {
  const react = results.find((result) => result.mode === "react-konva").summary;
  const konva = results.find((result) => result.mode === "imperative-konva").summary;
  const ratio = (reactValue, konvaValue) => round(reactValue / konvaValue, 3);

  const coldReadyUnder2s = react.navToReadyMs.mean < 2000;
  const panP95WithinBudget = react.frameIntervalMsP95.mean <= 33.4;
  const drawMeanWithinBudget = react.drawMsMean.mean <= 16.7;
  const mountRatio = ratio(react.mountMs.mean, konva.mountMs.mean);
  const panWorkRatio = ratio(react.drawMsMean.mean, konva.drawMsMean.mean);
  const heapRatio = ratio(react.jsHeapUsedBytes.mean, konva.jsHeapUsedBytes.mean);
  const within25Percent =
    mountRatio <= 1.25 && panWorkRatio <= 1.25 && heapRatio <= 1.25;

  return {
    rule: "Keep React-Konva only if cold ready < 2 s, pan p95 frame interval <= 33.4 ms, pan mean draw work <= 16.7 ms, and react/konva ratios <= 1.25 for cold mount, pan mean draw work and JS heap.",
    checks: {
      coldReadyUnder2s,
      panP95WithinBudget,
      drawMeanWithinBudget,
      within25Percent,
    },
    reactVsKonva: {
      coldMountRatio: mountRatio,
      panMeanDrawWorkRatio: panWorkRatio,
      jsHeapUsedRatio: heapRatio,
    },
    recommendedRenderer: coldReadyUnder2s && panP95WithinBudget && drawMeanWithinBudget && within25Percent
      ? "react-konva"
      : "imperative-konva",
  };
}

export async function runBenchmark() {
  await buildPages();
  const { server, baseUrl } = await startStaticServer();
  let browser;
  try {
    const executablePath = findBrowserExecutable();
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
    });
    const startedAt = new Date().toISOString();
    const rawRuns = [];
    for (let run = 1; run <= RUNS; run += 1) {
      for (const mode of MODES) {
        rawRuns.push(await runOnce(browser, baseUrl, mode, run));
      }
    }
    const firstMeta = rawRuns[0]?.meta ?? {};
    const results = MODES.map((mode) =>
      summarizeMode(
        mode,
        rawRuns.filter((run) => run.mode === mode),
      ),
    );
    const fixture = createBoardFixture(2000);
    return {
      generatedAt: startedAt,
      environment: {
        node: process.version,
        platform: `${os.platform()} ${os.release()}`,
        arch: os.arch(),
        cpu: os.cpus()[0]?.model ?? "unknown",
        cpuCount: os.cpus().length,
        totalMemoryBytes: os.totalmem(),
        browserVersion: browser.version(),
        ...firstMeta,
      },
      settings: {
        runs: RUNS,
        panFrames: FRAMES,
        objectCount: fixture.length,
        viewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
        cacheControl: "no-store",
      },
      snapshot: measureSnapshotSize(fixture),
      results,
      decision: decide(results),
    };
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runBenchmark()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
