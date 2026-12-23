import { existsSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import WebSocket from "ws";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const WEB_URL = (process.env.S5_WEB_URL ?? "https://mirro-seven-dusky.vercel.app").replace(/\/+$/u, "");
const BACKEND_URL = (process.env.S5_BACKEND_URL ?? "https://mirro.fly.dev").replace(/\/+$/u, "");
const WS_URL = process.env.S5_WS_URL ?? "wss://mirro.fly.dev/realtime";
const IDLE_MINUTES = Number(process.env.S5_IDLE_MINUTES ?? "15");
const SLEEP_MINUTES = Number(process.env.S5_SLEEP_MINUTES ?? "30");
const OUT_FILE = process.env.S5_IDLE_OUT ?? path.join(os.tmpdir(), "mirro-s5-idle-result.json");

function loadLocalEnv() {
  const file = process.env.S5_ENV_FILE ?? path.join(ROOT, ".env.s5.local");
  const env = {};
  if (!existsSync(file)) return env;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/u)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u);
    if (match) env[match[1]] = match[2].trim().replace(/^["']|["']$/gu, "");
  }
  return env;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function log(event, details = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...details }));
}

function findBrowserExecutable() {
  const override = process.env.CHROME_PATH ?? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (override && existsSync(override)) return override;
  try {
    const managed = chromium.executablePath();
    if (managed && existsSync(managed)) return managed;
  } catch {
    // Fall through to system browsers.
  }
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        ]
      : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return candidates.find((candidate) => existsSync(candidate));
}

async function http(url, { method = "GET", headers = {}, body, timeout = 30_000 } = {}) {
  const started = performance.now();
  const response = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeout) });
  const text = await response.text();
  const ms = performance.now() - started;
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, text, json, ms };
}

function connectWs(url, { origin, timeout = 15_000 } = {}) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const ws = new WebSocket(url, { origin, handshakeTimeout: timeout });
    const messages = [];
    const waiters = [];
    const pingTimes = [];
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("ws connect timeout"));
    }, timeout);
    ws.on("message", (data) => {
      const parsed = JSON.parse(data.toString("utf8"));
      messages.push(parsed);
      for (const waiter of [...waiters]) {
        if (waiter.predicate(parsed)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          clearTimeout(waiter.timer);
          waiter.resolve({ parsed, at: performance.now() });
        }
      }
    });
    ws.on("ping", () => pingTimes.push(Date.now()));
    ws.waitFor = (predicate, waitMs = 10_000) =>
      new Promise((resolveWait, rejectWait) => {
        const existing = messages.find(predicate);
        if (existing) {
          resolveWait({ parsed: existing, at: performance.now() });
          return;
        }
        const waiter = {
          predicate,
          resolve: resolveWait,
          timer: setTimeout(() => {
            waiters.splice(waiters.indexOf(waiter), 1);
            rejectWait(new Error("timed out waiting for ws message"));
          }, waitMs),
        };
        waiters.push(waiter);
      });
    ws.pingTimes = pingTimes;
    ws.once("open", () => {
      clearTimeout(timer);
      resolve({ ws, handshakeMs: performance.now() - started });
    });
    ws.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function measurePingStats(pingTimes) {
  if (pingTimes.length < 2) return null;
  const intervals = [];
  for (let i = 1; i < pingTimes.length; i += 1) intervals.push(pingTimes[i] - pingTimes[i - 1]);
  return {
    count: pingTimes.length,
    elapsedMs: pingTimes[pingTimes.length - 1] - pingTimes[0],
    avgIntervalMs: Math.round(intervals.reduce((sum, value) => sum + value, 0) / intervals.length),
    minIntervalMs: Math.min(...intervals),
    maxIntervalMs: Math.max(...intervals),
  };
}

async function main() {
  const localEnv = loadLocalEnv();
  const startedAt = Date.now();
  const pageErrors = [];
  const consoleErrors = [];
  const browser = await chromium.launch({
    headless: true,
    ...(findBrowserExecutable() ? { executablePath: findBrowserExecutable() } : {}),
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  const session = await http(`${WEB_URL}/api/eval/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: WEB_URL },
    body: "{}",
  });
  const token = session.json?.owner_token;
  if (session.status !== 201 || !token) throw new Error("eval session unavailable");

  await page.goto(`${WEB_URL}/`, { waitUntil: "load", timeout: 30_000 });
  await page.waitForFunction(() => window.__s5?.getState().connection === "connected", null, { timeout: 20_000 });
  const pageStateStart = await page.evaluate(() => window.__s5.getState());
  const connectedSinceStart = pageStateStart.connectedSince;

  const { ws, handshakeMs } = await connectWs(WS_URL, { origin: WEB_URL });
  ws.send(JSON.stringify({ type: "auth", token }));
  const syncStart = performance.now();
  await ws.waitFor((message) => message.type === "sync");
  const syncMs = performance.now() - syncStart;
  log("idle_start", { idleMinutes: IDLE_MINUTES, sleepMinutes: SLEEP_MINUTES, handshakeMs, syncMs });

  for (let minute = 1; minute <= IDLE_MINUTES; minute += 1) {
    await sleep(60_000);
    if (minute % 5 === 0 || minute === IDLE_MINUTES) {
      log("idle_progress", {
        minute,
        totalMinutes: IDLE_MINUTES,
        pageConnection: await page.evaluate(() => window.__s5.getState().connection),
        pingCount: ws.pingTimes.length,
        wsState: ws.readyState,
      });
    }
  }

  const pageStateEnd = await page.evaluate(() => window.__s5.getState());
  const pingStats = await measurePingStats(ws.pingTimes);
  const statusHistory = pageStateEnd.statusHistory.map((entry) => `${entry.connection}/${entry.saveStatus}`);
  const dropped = pageStateEnd.connectedSince !== connectedSinceStart;
  const transitions = pageStateEnd.statusHistory;
  const offlineIndex = transitions.findIndex((entry) => entry.connection === "offline");
  const reconnectTransition =
    offlineIndex >= 0
      ? transitions.slice(offlineIndex + 1).find((entry) => entry.connection === "connected" && transitions.indexOf(entry) > offlineIndex)
      : null;
  const reconnectAfterDropMs = reconnectTransition
    ? reconnectTransition.at - transitions[offlineIndex].at
    : null;
  const sawOfflineThenSaved = transitions.some(
    (entry, index) =>
      index > 0 &&
      entry.connection === "offline" &&
      transitions.slice(index + 1).some((later) => later.connection === "connected" && later.saveStatus === "Saved"),
  );
  const noDropHealthy =
    !dropped &&
    ws.readyState === WebSocket.OPEN &&
    (pingStats?.count ?? 0) >= Math.max(2, Math.floor((IDLE_MINUTES * 60) / 20) - 5);
  const dropRecovered =
    dropped && sawOfflineThenSaved && reconnectAfterDropMs !== null && reconnectAfterDropMs < 5000;
  const v5 = {
    passed:
      pageStateEnd.connection === "connected" &&
      (noDropHealthy || dropRecovered) &&
      pageErrors.length === 0 &&
      consoleErrors.length === 0,
    measurements: {
      idleMinutes: IDLE_MINUTES,
      pageConnection: pageStateEnd.connection,
      connectedSinceStart,
      connectedSinceEnd: pageStateEnd.connectedSince,
      connectedForMs: pageStateEnd.connectedSince ? Date.now() - pageStateEnd.connectedSince : null,
      dropped,
      noDropHealthy,
      dropRecovered,
      reconnectAfterDropMs,
      statusHistory,
      rawWsState: ws.readyState,
      pingStats,
      pageErrors,
      consoleErrors,
    },
  };
  log("v5_result", { passed: v5.passed, pingCount: pingStats?.count ?? 0 });
  ws.close();
  await page.close();
  await context.close();
  await browser.close();

  const sleepStartedAt = Date.now();
  log("v6_sleep_start", { sleepMinutes: SLEEP_MINUTES });
  await sleep(SLEEP_MINUTES * 60_000);
  log("v6_measure_start", { idleSinceMs: Date.now() - sleepStartedAt });

  // First REST call after the idle window (no database query).
  const firstWebRest = await http(`${WEB_URL}/api/config`);
  const firstDirectRest = await http(`${BACKEND_URL}/api/config`);
  // First WebSocket connect after the idle window (auth triggers a database sync query).
  const wsStart = await connectWs(WS_URL, { origin: WEB_URL });
  const authStart = performance.now();
  wsStart.ws.send(JSON.stringify({ type: "auth", token }));
  await wsStart.ws.waitFor((message) => message.type === "sync");
  const firstWsSyncMs = performance.now() - authStart;
  wsStart.ws.close();
  // First explicit database query latency.
  const firstReadyz = await http(`${BACKEND_URL}/readyz`);
  const secondWebRest = await http(`${WEB_URL}/api/config`);

  const v6 = {
    passed:
      firstWebRest.status === 200 &&
      firstWebRest.json?.eval_mode === true &&
      firstWebRest.ms < 500 &&
      wsStart.handshakeMs < 1000 &&
      firstReadyz.status === 200 &&
      firstReadyz.json?.ok === true,
    measurements: {
      sleepMinutes: SLEEP_MINUTES,
      actualIdleMs: Date.now() - sleepStartedAt,
      firstWebRestMs: Math.round(firstWebRest.ms * 100) / 100,
      firstWebRestStatus: firstWebRest.status,
      firstDirectRestMs: Math.round(firstDirectRest.ms * 100) / 100,
      firstDirectRestStatus: firstDirectRest.status,
      firstWsHandshakeMs: Math.round(wsStart.handshakeMs * 100) / 100,
      firstWsSyncMs: Math.round(firstWsSyncMs * 100) / 100,
      firstReadyzMs: Math.round(firstReadyz.ms * 100) / 100,
      firstReadyzStatus: firstReadyz.status,
      firstDbQueryMs: firstReadyz.json?.db_ms ?? null,
      region: firstReadyz.json?.region ?? null,
      secondWebRestMs: Math.round(secondWebRest.ms * 100) / 100,
      throttled: localEnv.DATABASE_URL ? false : null,
    },
  };
  log("v6_result", { passed: v6.passed, ...v6.measurements });

  const output = {
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    web: WEB_URL,
    backend: BACKEND_URL,
    v5,
    v6,
  };
  writeFileSync(OUT_FILE, `${JSON.stringify(output, null, 2)}\n`);
  console.log("=== IDLE CHECK SUMMARY ===");
  console.log(JSON.stringify(output, null, 2));
  if (!v5.passed || !v6.passed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
