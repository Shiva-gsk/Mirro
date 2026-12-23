import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { chromium } from "playwright";
import pg from "pg";
import WebSocket from "ws";

const { Client: PgClient } = pg;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");

const WEB_URL = trimSlash(process.env.S5_WEB_URL ?? "https://mirro-seven-dusky.vercel.app");
const BACKEND_URL = trimSlash(process.env.S5_BACKEND_URL ?? "https://mirro.fly.dev");
const WS_URL = process.env.S5_WS_URL ?? "wss://mirro.fly.dev/realtime";
const PREVIEW_URL =
  process.env.S5_PREVIEW_URL ??
  "https://mirro-ojn7jdtpm-shiva-gsks-projects.vercel.app";
const VERCEL_PROJECT_ID = process.env.S5_VERCEL_PROJECT_ID ?? "prj_Wa3rYrBQwA3Rw22mQPG6nUoIi4Aj";
const VERCEL_TEAM_ID = process.env.S5_VERCEL_TEAM_ID ?? "team_5Z3mSlC0j8ht19Lf8XdNhdDK";
const FLY_APP = process.env.S5_FLY_APP ?? "mirro";
const FLYCTL = process.env.S5_FLYCTL ?? "flyctl";
const VERCEL_CLI = process.env.S5_VERCEL_CLI ?? "vercel";
const RUN_ID = randomUUID().slice(0, 8);

function trimSlash(value) {
  return value.replace(/\/+$/u, "");
}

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

const localEnv = loadLocalEnv();
if (localEnv.FLY_IO_TOKEN) process.env.FLY_API_TOKEN = localEnv.FLY_IO_TOKEN;
if (localEnv.VERCEL_TOKEN) process.env.VERCEL_TOKEN = localEnv.VERCEL_TOKEN;
process.env.VERCEL_ORG_ID = VERCEL_TEAM_ID;
process.env.VERCEL_PROJECT_ID = VERCEL_PROJECT_ID;

const results = {};
const runId = `${RUN_ID}-${Date.now().toString(36)}`;

function record(id, passed, measurements = {}, notes = "") {
  results[id] = { passed, measurements, notes };
  console.log(`[${passed ? "PASS" : "FAIL"}] ${id} ${notes}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeout = 15_000, interval = 100, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out after ${timeout}ms waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

function percentile(samples, p) {
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function stats(samples) {
  const rounded = samples.map((value) => Math.round(value * 100) / 100);
  return {
    n: rounded.length,
    min: Math.min(...rounded),
    p50: percentile(rounded, 50),
    p95: percentile(rounded, 95),
    max: Math.max(...rounded),
  };
}

async function http(url, { method = "GET", headers = {}, body, timeout = 30_000, attempts = 3 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const started = performance.now();
    try {
      const response = await fetch(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(timeout),
      });
      const text = await response.text();
      const elapsed = performance.now() - started;
      let json = null;
      if (text.length > 0) {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      return {
        status: response.status,
        headers: response.headers,
        text,
        json,
        ms: elapsed,
      };
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await sleep(750 * attempt);
    }
  }
  throw lastError;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function runCli(command, args, options = {}) {
  if (command.endsWith(".js") || command.endsWith(".mjs")) {
    return spawnSync(process.execPath, [command, ...args], options);
  }
  if (process.platform === "win32" && /\.(?:cmd|bat)$/iu.test(command)) {
    const quoted = args.map((arg) => `"${String(arg).replaceAll('"', '\\"')}"`).join(" ");
    return spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${command}" ${quoted}`], options);
  }
  return spawnSync(command, args, options);
}

function connectWs(url, { origin, perMessageDeflate = false, timeout = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const ws = new WebSocket(url, {
      origin,
      perMessageDeflate,
      handshakeTimeout: timeout,
    });
    const messages = [];
    const waiters = [];
    let pingCount = 0;
    let closeInfo = null;
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`Timed out connecting to ${url}`));
    }, timeout);
    ws.on("message", (data) => {
      const raw = data.toString("utf8");
      const parsed = JSON.parse(raw);
      messages.push({ parsed, raw });
      for (const waiter of [...waiters]) {
        if (waiter.predicate(parsed)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          clearTimeout(waiter.timer);
          waiter.resolve(parsed);
        }
      }
    });
    ws.on("ping", () => {
      pingCount += 1;
    });
    ws.on("close", (code, reason) => {
      closeInfo = { code, reason: reason.toString() };
    });
    ws.waitFor = (predicate, waitMs = 10_000) => {
      const existing = messages.find((entry) => predicate(entry.parsed));
      if (existing) return Promise.resolve(existing.parsed);
      return new Promise((resolveWait, rejectWait) => {
        const waiter = {
          predicate,
          resolve: resolveWait,
          timer: setTimeout(() => {
            waiters.splice(waiters.indexOf(waiter), 1);
            rejectWait(new Error("Timed out waiting for WebSocket message"));
          }, waitMs),
        };
        waiters.push(waiter);
      });
    };
    ws.messages = messages;
    ws.pingCount = () => pingCount;
    ws.closeInfo = () => closeInfo;
    ws.once("open", () => {
      clearTimeout(timer);
      resolve({ ws, handshakeMs: performance.now() - started, messages });
    });
    ws.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function waitRejectedUpgrade(url, origin, timeout = 8000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { origin, handshakeTimeout: timeout });
    const timer = setTimeout(() => {
      ws.terminate();
      resolve({ rejected: false, error: "timeout" });
    }, timeout);
    ws.once("unexpected-response", (_request, response) => {
      clearTimeout(timer);
      resolve({ rejected: true, statusCode: response.statusCode });
      ws.terminate();
    });
    ws.once("open", () => {
      clearTimeout(timer);
      ws.close();
      resolve({ rejected: false, error: "unexpected_open" });
    });
    ws.once("error", (error) => {
      clearTimeout(timer);
      resolve({ rejected: true, statusCode: null, error: error.message });
    });
  });
}

function rawHttps(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, { headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        resolve({
          status: response.statusCode,
          headers: response.headers,
          bytes: Buffer.concat(chunks).length,
        });
      });
    });
    request.on("error", reject);
    request.setTimeout(20_000, () => request.destroy(new Error("raw https timeout")));
    request.end();
  });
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

async function launchBrowser() {
  const executablePath = findBrowserExecutable();
  return chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
}

async function pageState(page) {
  return page.evaluate(() => window.__s5.getState());
}

async function openLivePage(context, url = WEB_URL, { waitConnected = true } = {}) {
  const page = await context.newPage();
  const consoleMessages = [];
  const pageErrors = [];
  page.on("console", (message) => consoleMessages.push({ type: message.type(), text: message.text() }));
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`${url}/`, { waitUntil: "load", timeout: 30_000 });
  await page.waitForFunction(() => window.__s5?.getState().ready === true, null, { timeout: 20_000 });
  if (waitConnected) {
    await page.waitForFunction(() => window.__s5.getState().connection === "connected", null, {
      timeout: 20_000,
    });
  }
  return { page, consoleMessages, pageErrors };
}

async function createEvalSession() {
  const response = await http(`${WEB_URL}/api/eval/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: WEB_URL },
    body: "{}",
  });
  return response;
}

async function authenticateRaw(ws, token) {
  ws.send(JSON.stringify({ type: "auth", token }));
  return ws.waitFor((message) => message.type === "sync");
}

async function globalpingPing(target, locations = ["India", "United States", "Germany"], limit = locations.length) {
  try {
    const create = await fetch("https://api.globalping.io/v1/measurements", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "mirro-s5-verification/1.0" },
      body: JSON.stringify({ type: "ping", target, locations: locations.map((magic) => ({ magic })), limit }),
      signal: AbortSignal.timeout(15_000),
    });
    if (create.status !== 202) return { target, error: `create_status_${create.status}` };
    const { id } = await create.json();
    for (let i = 0; i < 30; i += 1) {
      await sleep(2000);
      const poll = await fetch(`https://api.globalping.io/v1/measurements/${id}`, {
        signal: AbortSignal.timeout(15_000),
      });
      const data = await poll.json();
      if (data.status === "finished") {
        return {
          target,
          probes: data.results.map((item) => ({
            city: item.probe.city,
            country: item.probe.country,
            status: item.result.status,
            avgMs: item.result.stats?.avg ?? null,
            minMs: item.result.stats?.min ?? null,
            maxMs: item.result.stats?.max ?? null,
          })),
        };
      }
    }
    return { target, error: "timeout" };
  } catch (error) {
    return { target, error: error.message };
  }
}

async function runV1() {
  const statuses = [200, 201, 202, 204, 400, 401, 403, 404, 409, 503];
  const statusResults = {};
  let statusPass = true;
  for (const status of statuses) {
    const body = status === 204 ? undefined : JSON.stringify({ v1: status, runId });
    const requestId = `v1-${runId}-${status}`;
    const response = await http(`${WEB_URL}/api/probe?status=${status}`, {
      method: "POST",
      headers: {
        Authorization: "Bearer live-v1-probe-token",
        "Content-Type": "application/json",
        "X-Request-Id": requestId,
      },
      body,
    });
    const echoedId = response.headers.get("x-request-id");
    let ok = response.status === status && echoedId === requestId;
    if (status !== 204) {
      const json = response.json ?? {};
      ok =
        ok &&
        json.status === status &&
        json.request_id === requestId &&
        json.authorization_present === true &&
        json.authorization_sha256 === sha256("Bearer live-v1-probe-token") &&
        !response.text.includes("live-v1-probe-token");
    } else {
      ok = ok && response.text === "";
    }
    statusResults[status] = ok ? "pass" : "fail";
    if (!ok) statusPass = false;
  }

  const prefix = '{"pad":"';
  const suffix = '"}';
  const exact = prefix + "x".repeat(262_144 - prefix.length - suffix.length) + suffix;
  const exactBytes = Buffer.byteLength(exact, "utf8");
  const accepted = await http(`${WEB_URL}/api/probe?status=200`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Request-Id": `v1-body-${runId}` },
    body: exact,
  });
  const acceptedOk =
    exactBytes === 262_144 &&
    accepted.status === 200 &&
    accepted.json?.body_bytes === 262_144 &&
    accepted.json?.body_sha256 === sha256(exact) &&
    accepted.json?.json_valid === true;

  const rejected = await http(`${WEB_URL}/api/probe?status=200`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: exact + " ",
  });
  const rejectedOk = rejected.status === 413;

  const latencies = { web: [], direct: [] };
  for (let i = 0; i < 3; i += 1) {
    await http(`${WEB_URL}/api/probe?status=200`);
    await http(`${BACKEND_URL}/api/probe?status=200`);
  }
  for (let i = 0; i < 21; i += 1) {
    const webResponse = await http(`${WEB_URL}/api/probe?status=200`, {
      headers: { "X-Request-Id": `v1-lat-web-${i}` },
    });
    latencies.web.push(webResponse.ms);
    const directResponse = await http(`${BACKEND_URL}/api/probe?status=200`, {
      headers: { "X-Request-Id": `v1-lat-direct-${i}` },
    });
    latencies.direct.push(directResponse.ms);
  }
  const webStats = stats(latencies.web);
  const directStats = stats(latencies.direct);
  const added = {
    p50: Math.round((webStats.p50 - directStats.p50) * 100) / 100,
    p95: Math.round((webStats.p95 - directStats.p95) * 100) / 100,
  };

  const passed = statusPass && acceptedOk && rejectedOk;
  record(
    "V1",
    passed,
    {
      statuses: statusResults,
      body256kAccepted: acceptedOk,
      body256kBytes: accepted.json?.body_bytes ?? null,
      overLimitStatus: rejected.status,
      latencyMs: { web: webStats, direct: directStats, added },
    },
    `REST rewrite: statuses ${statusPass ? "ok" : "FAIL"}, 256KB ${acceptedOk ? "ok" : "FAIL"}, 413 ${rejectedOk ? "ok" : "FAIL"}, added p95 ${added.p95}ms`,
  );
}

async function runBrowserChecks(browser) {
  const context = await browser.newContext();
  let pageA;
  let pageB;
  let pageAErrors;
  let pageBErrors;
  let consoleA;
  let consoleB;
  try {
    ({ page: pageA, pageErrors: pageAErrors, consoleMessages: consoleA } = await openLivePage(context));
    ({ page: pageB, pageErrors: pageBErrors, consoleMessages: consoleB } = await openLivePage(context));

    const stateA = await pageState(pageA);
    const stateB = await pageState(pageB);
    const text = `v2-${runId}`;
    await pageA.fill("#object-text", text);
    await pageA.click("#add-form button[type=submit]");
    await waitFor(
      async () => {
        const state = await pageState(pageA);
        return state.objects.some((object) => object.text === text && object.status === "Saved");
      },
      { label: "page A saved via UI" },
    );
    const syncedB = await waitFor(
      async () => {
        const state = await pageState(pageB);
        return state.objects.find((object) => object.text === text && object.status === "Saved");
      },
      { label: "page B receives object over WSS" },
    );
    const syncedA = (await pageState(pageA)).objects.find((object) => object.text === text);
    const sameId = syncedA?.id === syncedB?.id;
    const passedV2 =
      stateA.connection === "connected" &&
      stateB.connection === "connected" &&
      stateA.wsUrl === WS_URL &&
      stateB.wsUrl === WS_URL &&
      sameId &&
      pageAErrors.length === 0 &&
      pageBErrors.length === 0;
    record(
      "V2",
      passedV2,
      {
        pageA: { connection: stateA.connection, wsUrl: stateA.wsUrl, evalBuild: stateA.evalBuild, evalActive: stateA.evalActive },
        pageB: { connection: stateB.connection, wsUrl: stateB.wsUrl },
        syncedObject: syncedB ? { id: syncedB.id, status: syncedB.status } : null,
        sameId,
        pageErrors: [...pageAErrors, ...pageBErrors],
      },
      `direct WSS from Vercel page synced two browsers (${syncedB?.id ?? "missing"})`,
    );

    // V3: origin and CSP
    const allowedOrigin = await http(`${WEB_URL}/api/config`, { headers: { Origin: WEB_URL } });
    const deniedWeb = await http(`${WEB_URL}/api/config`, { headers: { Origin: "https://evil.example" } });
    const deniedDirect = await http(`${BACKEND_URL}/api/config`, { headers: { Origin: "https://evil.example" } });
    const preflight = await http(`${WEB_URL}/api/config`, {
      method: "OPTIONS",
      headers: { Origin: WEB_URL, "Access-Control-Request-Method": "GET" },
    });
    const evilWs = await waitRejectedUpgrade(WS_URL, "https://evil.example");
    const sessionResponse = await createEvalSession();
    const wsToken = sessionResponse.json?.owner_token;
    let allowedWsPass = false;
    if (wsToken) {
      try {
        const { ws } = await connectWs(WS_URL, { origin: WEB_URL });
        const sync = await authenticateRaw(ws, wsToken);
        allowedWsPass = sync?.type === "sync";
        ws.close();
      } catch {
        allowedWsPass = false;
      }
    }
    const home = await http(`${WEB_URL}/`);
    const csp = home.headers.get("content-security-policy") ?? "";
    const cspOk =
      csp.includes("connect-src 'self' https://mirro.fly.dev wss://mirro.fly.dev") &&
      !csp.includes("ws://") &&
      !csp.includes("http://");
    const mixedOrCspConsole = [...consoleA, ...consoleB].filter((message) =>
      /content security policy|mixed content|securitypolicyviolation/iu.test(message.text),
    );
    const secureContext =
      (await pageA.evaluate(() => location.protocol)) === "https:" &&
      (await pageA.evaluate(() => window.__s5.getState().wsUrl)).startsWith("wss://");
    const passedV3 =
      allowedOrigin.status === 200 &&
      allowedOrigin.headers.get("access-control-allow-origin") === WEB_URL &&
      deniedWeb.status === 403 &&
      deniedWeb.json?.error === "forbidden_origin" &&
      deniedDirect.status === 403 &&
      preflight.status === 204 &&
      evilWs.rejected &&
      evilWs.statusCode === 403 &&
      allowedWsPass &&
      cspOk &&
      mixedOrCspConsole.length === 0 &&
      secureContext;
    record(
      "V3",
      passedV3,
      {
        allowedOriginStatus: allowedOrigin.status,
        acao: allowedOrigin.headers.get("access-control-allow-origin"),
        deniedWeb: { status: deniedWeb.status, error: deniedWeb.json?.error },
        deniedDirectStatus: deniedDirect.status,
        preflightStatus: preflight.status,
        evilWs,
        allowedWsPass,
        csp,
        cspOk,
        secureContext,
        consoleIssues: mixedOrCspConsole,
      },
      `origin allowlist/CORS/CSP ${passedV3 ? "ok" : "FAIL"}`,
    );

    // V4: negative control
    const vercelWsUrl = `wss://${new URL(WEB_URL).host}/realtime`;
    const negative = await waitRejectedUpgrade(vercelWsUrl, WEB_URL, 8000);
    const homeHtml = home.text;
    const assetPath = homeHtml.match(/\/assets\/index-[^"']+\.js/u)?.[0] ?? "";
    const assetResponse = assetPath ? await http(`${WEB_URL}${assetPath}`) : null;
    const usesVercelWs =
      stateA.wsUrl !== WS_URL ||
      (assetResponse?.text ?? "").includes(new URL(WEB_URL).host) ||
      (assetResponse?.text ?? "").includes("location.host");
    const passedV4 = negative.rejected && !usesVercelWs;
    record(
      "V4",
      passedV4,
      {
        vercelWsUrl,
        negative,
        pageWsUrl: stateA.wsUrl,
        assetContainsVercelHost: assetResponse?.text.includes(new URL(WEB_URL).host) ?? null,
      },
      `Vercel /realtime rejected (${negative.statusCode ?? negative.error}); app uses ${stateA.wsUrl}`,
    );

    // V7: 4 MB offline-merge frame from the deployed page
    const bigResult = await pageA.evaluate(async () => {
      const bytes = new Uint8Array(3 * 1024 * 1024);
      for (let offset = 0; offset < bytes.length; offset += 65_536) {
        crypto.getRandomValues(bytes.subarray(offset, Math.min(offset + 65_536, bytes.length)));
      }
      const parts = [];
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        parts.push(String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length))));
      }
      const payload = btoa(parts.join(""));
      const started = performance.now();
      const ack = await window.__s5.sendSyncStep2(payload);
      return { payloadLength: payload.length, ack, ms: performance.now() - started };
    });
    const postFrameText = `v7-${runId}`;
    await pageA.evaluate((text) => window.__s5.addObject(`v7-${crypto.randomUUID().slice(0, 8)}`, text), postFrameText);
    await waitFor(
      async () => {
        const state = await pageState(pageA);
        return state.connection === "connected" && state.objects.some((object) => object.text === postFrameText && object.status === "Saved");
      },
      { label: "post-4MB-frame save" },
    );
    const passedV7 =
      bigResult.payloadLength === 4_194_304 &&
      bigResult.ack?.bytes === 4_194_304 &&
      (await pageState(pageA)).connection === "connected";
    record(
      "V7",
      passedV7,
      { payloadBytes: bigResult.payloadLength, ack: bigResult.ack, roundTripMs: Math.round(bigResult.ms) },
      `4 MB sync-step2 frame accepted and connection remained open`,
    );

    // V8: brotli assets, permessage-deflate, snapshot size
    const brotli = await rawHttps(`${WEB_URL}${assetPath}`, { "Accept-Encoding": "br" });
    const decompressed = await http(`${WEB_URL}${assetPath}`);
    const assetText = decompressed.text;
    const wsCompressed = await connectWs(WS_URL, { origin: WEB_URL, perMessageDeflate: true });
    const syncCompressed = await authenticateRaw(wsCompressed.ws, wsToken);
    const extensions = wsCompressed.ws.extensions;
    wsCompressed.ws.close();
    const rawMessages = wsCompressed.messages.filter((entry) => entry.parsed.type === "sync");
    const syncRaw = rawMessages.at(-1)?.raw ?? JSON.stringify({ type: "sync", objects: syncCompressed.objects });
    const deflated = deflateRawSync(Buffer.from(syncRaw, "utf8"), { level: 6 });
    const passedV8 =
      brotli.status === 200 &&
      String(brotli.headers["content-encoding"] ?? "").includes("br") &&
      brotli.bytes < Buffer.byteLength(assetText, "utf8") &&
      extensions.includes("permessage-deflate");
    record(
      "V8",
      passedV8,
      {
        staticAsset: assetPath,
        contentEncoding: brotli.headers["content-encoding"] ?? null,
        compressedBytes: brotli.bytes,
        decompressedBytes: Buffer.byteLength(assetText, "utf8"),
        wsExtensions: extensions,
        snapshotRawBytes: Buffer.byteLength(syncRaw, "utf8"),
        snapshotDeflateEstimateBytes: deflated.length,
      },
      `brotli ${brotli.headers["content-encoding"]} asset ${brotli.bytes}/${Buffer.byteLength(assetText, "utf8")} bytes; WS ${extensions}`,
    );

    // V11: eval endpoint + hooks in production eval build
    const evalKeys = sessionResponse.json ? Object.keys(sessionResponse.json).sort() : [];
    const expectedKeys = ["board_id", "commenter_token", "editor_token", "owner_token", "viewer_token"];
    const sessionOk =
      sessionResponse.status === 201 &&
      JSON.stringify(evalKeys) === JSON.stringify(expectedKeys) &&
      /^[0-9a-f-]{36}$/u.test(sessionResponse.json?.board_id ?? "");
    const evalSurface = await pageA.evaluate(() => ({
      hasMirro: typeof window.__mirro === "object" && window.__mirro !== null,
      functions: window.__mirro
        ? ["getObjects", "connection", "unsyncedCount", "createSticky", "patch", "peers"].filter(
            (name) => typeof window.__mirro[name] === "function",
          )
        : [],
      badge: document.querySelector('[data-testid="eval-mode-badge"]')?.textContent ?? null,
      mirrorBefore: Boolean(document.querySelector('[data-testid="board-objects"]')),
    }));
    const evalText = `v11-${runId}`;
    await pageA.evaluate((text) => window.__mirro.createSticky({ x: 0, y: 0, text }), evalText);
    const evalSaved = await waitFor(
      async () =>
        pageA.evaluate((text) => {
          const objects = window.__mirro.getObjects();
          const mirror = document.querySelector('[data-testid="board-objects"]');
          const mirrored = mirror?.textContent?.includes(text) ?? false;
          return objects.some((object) => object.text === text) && mirrored;
        }, evalText),
      { label: "eval hook creates sticky and mirror updates" },
    );
    const config = await http(`${WEB_URL}/api/config`);
    const passedV11 =
      config.status === 200 &&
      config.json?.eval_mode === true &&
      sessionOk &&
      evalSurface.hasMirro &&
      evalSurface.functions.length === 6 &&
      evalSurface.badge === "Evaluation mode" &&
      evalSurface.mirrorBefore &&
      evalSaved;
    record(
      "V11",
      passedV11,
      {
        config: config.json,
        evalSessionStatus: sessionResponse.status,
        evalKeys,
        evalSurface,
        evalSaved,
      },
      `eval config/session/hooks active in production evaluation build`,
    );

    // V14: secret scan of production bundle + Vercel env + Fly secrets
    const bundleParts = [{ name: "index.html", text: homeHtml }];
    const assetPaths = new Set([
      ...homeHtml.matchAll(/\/assets\/[^"']+\.(?:js|css)/gu),
    ].map((match) => match[0]));
    const initialAssets = [...assetPaths];
    for (const asset of initialAssets) {
      const fetched = await http(`${WEB_URL}${asset}`);
      bundleParts.push({ name: asset, text: fetched.text });
      for (const match of fetched.text.matchAll(/\/assets\/[^"']+\.js/gu)) {
        assetPaths.add(match[0].replace(/^\.\//u, "/"));
      }
    }
    for (const asset of assetPaths) {
      if (bundleParts.some((part) => part.name === asset)) continue;
      const fetched = await http(`${WEB_URL}${asset}`);
      bundleParts.push({ name: asset, text: fetched.text });
    }
    const bundleText = bundleParts.map((part) => part.text).join("\n");
    const secretCandidates = new Map();
    for (const key of ["VERCEL_TOKEN", "FLY_IO_TOKEN", "OPENROUTER_API_KEY", "DATABASE_URL", "DATABASE_DIRECT_URL"]) {
      if (localEnv[key] && localEnv[key].length >= 12) secretCandidates.set(key, localEnv[key]);
    }
    if (wsToken && wsToken.length >= 12) secretCandidates.set("S5_WS_TOKEN", wsToken);
    const leakedSecrets = [...secretCandidates.entries()]
      .filter(([, value]) => bundleText.includes(value))
      .map(([key]) => key);
    const patterns = ["postgres://", "postgresql://", "neondb", "DATABASE_URL", "DATABASE_DIRECT_URL", "OPENROUTER", "AI_API_KEY", "FLY_IO_TOKEN", "VERCEL_TOKEN", "FLY_API_TOKEN"];
    const leakedPatterns = patterns.filter((pattern) => bundleText.includes(pattern));

    let vercelEnvKeys = null;
    let vercelEnvPass = false;
    try {
      const envResponse = await fetch(
        `https://api.vercel.com/v9/projects/${VERCEL_PROJECT_ID}/env?teamId=${VERCEL_TEAM_ID}`,
        { headers: { Authorization: `Bearer ${localEnv.VERCEL_TOKEN}` }, signal: AbortSignal.timeout(15_000) },
      );
      if (envResponse.ok) {
        const prompt = await envResponse.json();
        const envs = prompt.envs ?? prompt.env ?? [];
        vercelEnvKeys = envs.map((entry) => `${entry.key}:${(entry.target ?? []).join(",")}`).sort();
        vercelEnvPass = envs.every(
          (entry) => entry.key.startsWith("VITE_") && !["AI_API_KEY", "DATABASE_URL", "DATABASE_DIRECT_URL", "FLY_IO_TOKEN", "VERCEL_TOKEN"].includes(entry.key),
        );
      }
    } catch {
      vercelEnvPass = false;
    }

    let flySecretKeys = null;
    let flySecretPass = false;
    const flySecrets = spawnSync(FLYCTL, ["secrets", "list", "-a", FLY_APP, "--json"], {
      encoding: "utf8",
      env: process.env,
      timeout: 30_000,
    });
    if (flySecrets.status === 0) {
      try {
        const parsed = JSON.parse(flySecrets.stdout);
        const entries = Array.isArray(parsed) ? parsed : parsed.secrets ?? [];
        flySecretKeys = entries.map((entry) => entry.Name ?? entry.name).sort();
        flySecretPass = flySecretKeys.includes("AI_API_KEY") && flySecretKeys.includes("S5_WS_TOKEN");
      } catch {
        flySecretKeys = null;
      }
    } else {
      // Older flyctl versions print a table even with --json; parse names only.
      const names = [...flySecrets.stdout.matchAll(/^\s*[*-]?\s*([A-Z][A-Z0-9_]+)\s*│/gmu)].map((match) => match[1]);
      if (names.length > 0) {
        flySecretKeys = [...new Set(names)].sort();
        flySecretPass = flySecretKeys.includes("AI_API_KEY") && flySecretKeys.includes("S5_WS_TOKEN");
      }
    }

    const passedV14 =
      leakedSecrets.length === 0 &&
      leakedPatterns.length === 0 &&
      vercelEnvPass &&
      flySecretPass &&
      bundleText.length > 0;
    record(
      "V14",
      passedV14,
      {
        scannedAssets: bundleParts.map((part) => part.name),
        scannedBytes: Buffer.byteLength(bundleText, "utf8"),
        leakedSecrets,
        leakedPatterns,
        vercelEnvKeys,
        vercelEnvPass,
        flySecretKeys,
        flySecretPass,
      },
      `bundle secret scan ${leakedSecrets.length === 0 && leakedPatterns.length === 0 ? "clean" : "LEAK"}; backend-only AI_API_KEY=${flySecretPass}`,
    );

    return { pageA, pageB, context, wsToken, assetText: assetResponse?.text ?? "", homeHtml };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function runRestartCheck(browser, pageA, pageB) {
  const preText = `v9-pre-${runId}`;
  const preId = `v9pre-${runId}`;
  await pageA.evaluate(({ id, text }) => window.__s5.addObject(id, text), { id: preId, text: preText });
  await waitFor(
    async () => {
      const [a, b] = [await pageState(pageA), await pageState(pageB)];
      return a.objects.some((o) => o.text === preText && o.status === "Saved") &&
        b.objects.some((o) => o.text === preText && o.status === "Saved");
    },
    { label: "pre-restart object saved in both browsers" },
  );

  const status = spawnSync(FLYCTL, ["status", "--json", "-a", FLY_APP], {
    encoding: "utf8",
    env: process.env,
    timeout: 30_000,
  });
  if (status.status !== 0) throw new Error(`fly status failed: ${status.stderr}`);
  const parsed = JSON.parse(status.stdout);
  const machineId = parsed.Machines?.[0]?.id;
  if (!machineId) throw new Error("no Fly machine id found");

  const restartStartedAt = Date.now();
  const child = spawn(FLYCTL, ["machine", "restart", machineId, "-a", FLY_APP, "--skip-health-checks"], {
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let restartOutput = "";
  child.stdout.on("data", (chunk) => {
    restartOutput += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    restartOutput += chunk.toString();
  });
  const restartExit = new Promise((resolve) => child.once("close", (code) => resolve(code)));

  const offlineAt = await waitFor(
    async () => {
      const [a, b] = [await pageState(pageA), await pageState(pageB)];
      return a.connection !== "connected" || b.connection !== "connected" ? Date.now() : false;
    },
    { timeout: 30_000, interval: 100, label: "browsers observe offline" },
  );
  const offlineText = `v9-offline-${runId}`;
  const offlineId = `v9off-${runId}`;
  await pageA.evaluate(({ id, text }) => window.__s5.addObject(id, text), { id: offlineId, text: offlineText });
  await waitFor(
    async () => {
      const state = await pageState(pageA);
      return state.objects.some((object) => object.text === offlineText && object.status === "Saving");
    },
    { label: "offline pending object queued" },
  );

  let backendDownAt = null;
  let backendReadyAt = null;
  let stopHealthPoll = false;
  const healthPoll = (async () => {
    while (!stopHealthPoll) {
      let ok;
      try {
        const response = await http(`${BACKEND_URL}/readyz`, { timeout: 1000 });
        ok = response.status === 200;
      } catch {
        ok = false;
      }
      if (!ok && backendDownAt === null) backendDownAt = Date.now();
      if (ok && backendDownAt !== null && backendReadyAt === null) backendReadyAt = Date.now();
      await sleep(150);
    }
  })();

  const connectedAt = await waitFor(
    async () => {
      const [a, b] = [await pageState(pageA), await pageState(pageB)];
      if (a.connection === "connected" && b.connection === "connected") return Date.now();
      return false;
    },
    { timeout: 90_000, interval: 150, label: "browsers reconnect" },
  );
  stopHealthPoll = true;
  await Promise.all([healthPoll, restartExit]);
  await waitFor(
    async () => {
      const [a, b] = [await pageState(pageA), await pageState(pageB)];
      return a.objects.some((object) => object.text === offlineText && object.status === "Saved") &&
        b.objects.some((object) => object.text === offlineText && object.status === "Saved");
    },
    { timeout: 30_000, label: "offline pending object saved after reconnect" },
  );
  const stateAfterA = await pageState(pageA);
  const stateAfterB = await pageState(pageB);

  const dbClient = new PgClient({ connectionString: localEnv.DATABASE_DIRECT_URL || localEnv.DATABASE_URL });
  await dbClient.connect();
  let dbCounts;
  try {
    const ids = [`v9pre-${runId}`, `v9off-${runId}`];
    const rows = await dbClient.query(
      "SELECT id, count(*)::int AS count FROM s5_hello_objects WHERE id = ANY($1::text[]) GROUP BY id",
      [ids],
    );
    dbCounts = Object.fromEntries(rows.rows.map((row) => [row.id, row.count]));
  } finally {
    await dbClient.end();
  }

  const idsA = stateAfterA.objects.map((object) => object.id);
  const uniqueA = new Set(idsA).size === idsA.length;
  const idsB = stateAfterB.objects.map((object) => object.id);
  const uniqueB = new Set(idsB).size === idsB.length;
  const bothHavePre = stateAfterA.objects.some((object) => object.text === preText) &&
    stateAfterB.objects.some((object) => object.text === preText);
  const bothHaveOffline = stateAfterA.objects.some((object) => object.text === offlineText && object.status === "Saved") &&
    stateAfterB.objects.some((object) => object.text === offlineText && object.status === "Saved");
  const reconnectAfterReadyMs =
    backendReadyAt && connectedAt > backendReadyAt ? connectedAt - backendReadyAt : null;
  const offlineDurationMs = connectedAt - offlineAt;
  const statusHistoryA = stateAfterA.statusHistory.map((entry) => `${entry.connection}/${entry.saveStatus}`);
  const statusHistoryB = stateAfterB.statusHistory.map((entry) => `${entry.connection}/${entry.saveStatus}`);
  const sawOffline = statusHistoryA.some((entry) => entry.startsWith("offline")) &&
    statusHistoryB.some((entry) => entry.startsWith("offline"));
  const noDuplicateDb = dbCounts[`v9pre-${runId}`] === 1 && dbCounts[`v9off-${runId}`] === 1;
  const backendDownDurationMs = backendReadyAt && backendDownAt ? backendReadyAt - backendDownAt : null;
  const withinFiveSeconds =
    reconnectAfterReadyMs === null ? offlineDurationMs < 5000 : reconnectAfterReadyMs < 5000;
  const passed =
    bothHavePre &&
    bothHaveOffline &&
    uniqueA &&
    uniqueB &&
    noDuplicateDb &&
    sawOffline &&
    withinFiveSeconds;
  record(
    "V9",
    passed,
    {
      machineId,
      restartExitCode: await restartExit,
      restartOutput: restartOutput.trim().slice(-300),
      offlineObservedAfterMs: offlineAt - restartStartedAt,
      backendDownAtMs: backendDownAt ? backendDownAt - restartStartedAt : null,
      backendReadyAtMs: backendReadyAt ? backendReadyAt - restartStartedAt : null,
      backendDownDurationMs,
      connectedAtMs: connectedAt - restartStartedAt,
      reconnectAfterBackendReadyMs: reconnectAfterReadyMs,
      offlineDurationMs,
      withinFiveSeconds,
      statusHistoryA,
      statusHistoryB,
      bothHavePre,
      bothHaveOffline,
      uniqueA,
      uniqueB,
      dbCounts,
      noDuplicateDb,
    },
    `restart offline ${offlineDurationMs}ms, reconnected${reconnectAfterReadyMs === null ? "" : ` ${reconnectAfterReadyMs}ms after ready`}; Offline->Saved preserved objects`,
  );
}

async function runV10() {
  const stageErrors = {};
  const readySamples = [];
  let readyLast = null;
  try {
    for (let i = 0; i < 5; i += 1) {
      const response = await http(`${BACKEND_URL}/readyz`, { timeout: 15_000 });
      readyLast = response.json;
      if (typeof response.json?.db_ms === "number") readySamples.push(response.json.db_ms);
      await sleep(150);
    }
  } catch (error) {
    stageErrors.readyz = error.message;
  }
  const dbRegionMatch = String(localEnv.DATABASE_URL ?? "").match(/\.([a-z0-9-]+)\.aws\.neon\.tech/u);
  const backendRegion = readyLast?.region ?? null;
  const dbRegion = dbRegionMatch?.[1] ?? null;
  const sameRegion = Boolean(backendRegion && dbRegion && backendRegion === dbRegion);

  let xVercelId = null;
  try {
    const webHome = await http(`${WEB_URL}/`, { timeout: 20_000 });
    xVercelId = webHome.headers.get("x-vercel-id");
  } catch (error) {
    stageErrors.webHome = error.message;
  }

  const localWeb = [];
  const localBackend = [];
  try {
    // Warm once so cold connection setup does not skew the distribution.
    await http(`${WEB_URL}/api/probe?status=200`, { timeout: 20_000 });
    await http(`${BACKEND_URL}/api/probe?status=200`, { timeout: 20_000 });
    for (let i = 0; i < 15; i += 1) {
      localWeb.push((await http(`${WEB_URL}/api/probe?status=200`, { timeout: 20_000 })).ms);
      localBackend.push((await http(`${BACKEND_URL}/api/probe?status=200`, { timeout: 20_000 })).ms);
    }
  } catch (error) {
    stageErrors.localHttp = error.message;
  }

  let geo;
  try {
    const geoResponse = await http("https://ifconfig.co/json", { timeout: 8000 });
    geo = geoResponse.json
      ? { city: geoResponse.json.city, country: geoResponse.json.country, asn_org: geoResponse.json.asn_org }
      : null;
  } catch {
    geo = null;
  }

  let flyPing = { error: "not_run" };
  let webPing = { error: "not_run" };
  try {
    [flyPing, webPing] = await Promise.all([
      globalpingPing(new URL(BACKEND_URL).host, ["India", "Germany"], 2),
      globalpingPing(new URL(WEB_URL).host, ["India", "Germany"], 2),
    ]);
  } catch (error) {
    stageErrors.globalping = error.message;
  }

  const handshakes = [];
  try {
    for (let i = 0; i < 5; i += 1) {
      const { ws, handshakeMs } = await connectWs(WS_URL, { origin: WEB_URL, timeout: 10_000 });
      handshakes.push(handshakeMs);
      ws.close();
      await sleep(100);
    }
  } catch (error) {
    stageErrors.handshake = error.message;
  }
  const handshakeStats = handshakes.length > 0 ? stats(handshakes) : null;

  const globalpingOk = [flyPing, webPing].every(
    (entry) => Array.isArray(entry.probes) && entry.probes.length >= 2 && entry.probes.some((probe) => probe.avgMs !== null),
  );
  const passed =
    readyLast?.ok === true &&
    readyLast?.db === "ok" &&
    readyLast?.region === "iad" &&
    readySamples.length === 5 &&
    localWeb.length === 15 &&
    localBackend.length === 15 &&
    handshakes.length === 5 &&
    globalpingOk &&
    Object.keys(stageErrors).length === 0;
  record(
    "V10",
    passed,
    {
      backend: {
        region: backendRegion,
        dbRegion,
        sameRegion,
        readyz: readyLast,
        dbMsSamples: readySamples,
      },
      edge: { xVercelId },
      runnerGeo: geo,
      localHttpMs: {
        web: localWeb.length > 0 ? stats(localWeb) : null,
        backend: localBackend.length > 0 ? stats(localBackend) : null,
      },
      globalping: { fly: flyPing, web: webPing },
      wsHandshakeMs: handshakeStats,
      stageErrors,
    },
    `region ${backendRegion} vs Neon ${dbRegion}${sameRegion ? " (same region)" : " (cross-region deviation recorded)"}; WS handshake p50 ${handshakeStats?.p50 ?? "n/a"}ms`,
  );
}

async function runPreviewAndBuildLock() {
  const publicPreview = await http(PREVIEW_URL, { timeout: 20_000 });
  const publicProtected =
    publicPreview.status === 200 &&
    /Protected Deployment|Login - Vercel|Vercel Authentication/iu.test(publicPreview.text) &&
    !publicPreview.text.includes("Mirro S5 hello");

  const previewOriginConfig = await http(`${BACKEND_URL}/api/config`, {
    headers: { Origin: PREVIEW_URL },
  });
  const previewEvil = await waitRejectedUpgrade(WS_URL, PREVIEW_URL);
  const previewOriginRejected =
    previewOriginConfig.status === 403 &&
    previewOriginConfig.json?.error === "forbidden_origin" &&
    previewEvil.rejected &&
    previewEvil.statusCode === 403;

  let previewHtml = null;
  let previewAsset = null;
  let previewAssetText = null;
  if (VERCEL_CLI && existsSync(VERCEL_CLI)) {
    const htmlResult = runCli(VERCEL_CLI, ["curl", `${PREVIEW_URL}/`, "--yes"], {
      encoding: "utf8",
      env: process.env,
      timeout: 60_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    if (htmlResult.status === 0) {
      previewHtml = htmlResult.stdout;
      const assetMatch = previewHtml.match(/\/assets\/index-[^"']+\.js/u);
      if (assetMatch) {
        previewAsset = assetMatch[0];
        const assetResult = runCli(VERCEL_CLI, ["curl", `${PREVIEW_URL}${previewAsset}`, "--yes"], {
          encoding: "utf8",
          env: process.env,
          timeout: 60_000,
          maxBuffer: 20 * 1024 * 1024,
        });
        if (assetResult.status === 0) previewAssetText = assetResult.stdout;
      }
    }
  }
  const markers = ["__mirro", "board-objects", "eval-mode-badge", "Evaluation mode"];
  const previewNoMarkers =
    typeof previewHtml === "string" &&
    previewHtml.includes("Mirro S5 hello") &&
    typeof previewAssetText === "string" &&
    markers.every((marker) => !previewHtml.includes(marker) && !previewAssetText.includes(marker));
  const previewSecretsLeaked = previewAssetText
    ? ["postgres://", "neondb", "DATABASE_URL", "OPENROUTER", "AI_API_KEY", "VERCEL_TOKEN", "FLY_IO_TOKEN"].filter((pattern) =>
        previewAssetText.includes(pattern),
      )
    : ["preview_asset_unavailable"];

  const local = spawnSync(
    process.execPath,
    ["--test", "--test-concurrency=1", "tests/spikes/s5/hello.test.mjs", "tests/spikes/s5/web.test.mjs"],
    { encoding: "utf8", cwd: ROOT, timeout: 120_000, maxBuffer: 20 * 1024 * 1024 },
  );
  const localTestsPass = local.status === 0;

  record(
    "V12",
    localTestsPass && previewNoMarkers && previewSecretsLeaked.length === 0,
    {
      localTestExit: local.status,
      localTestTail: local.stdout.trim().split(/\r?\n/u).slice(-14),
      previewNoMarkers,
      previewSecretsLeaked,
      note: "Production is the evaluation deployment (EVAL_MODE=true, VITE_EVAL_MODE=true); /api/eval/session=404 with EVAL_MODE=false is proven in hello.test.mjs, normal-bundle marker absence in web.test.mjs and the preview bundle.",
    },
    `non-eval build lock local tests ${localTestsPass ? "pass" : "FAIL"}, preview markers absent=${previewNoMarkers}`,
  );

  record(
    "V13",
    publicProtected && previewOriginRejected && previewNoMarkers && previewSecretsLeaked.length === 0,
    {
      previewUrl: PREVIEW_URL,
      publicPreviewStatus: publicPreview.status,
      publicProtected,
      previewOriginConfig: { status: previewOriginConfig.status, error: previewOriginConfig.json?.error },
      previewEvil,
      previewOriginRejected,
      previewAsset,
      previewNoMarkers,
      previewSecretsLeaked,
    },
    `preview public access protected; preview origin refused by Fly; preview bundle ${previewAsset ?? "unknown"}`,
  );
}

async function main() {
  const browser = await launchBrowser();
  let context;
  try {
    await runV1();
    const browserContext = browser;
    const opened = await runBrowserChecks(browserContext);
    context = opened.context;
    await runRestartCheck(browserContext, opened.pageA, opened.pageB);
    await runV10();
    await runPreviewAndBuildLock();
  } finally {
    await context?.close().catch(() => {});
    await browser.close().catch(() => {});
  }
  const summary = Object.fromEntries(
    Object.entries(results).map(([id, value]) => [id, value.passed]),
  );
  console.log("\n=== LIVE VERIFICATION SUMMARY ===");
  console.log(JSON.stringify({ runId, web: WEB_URL, backend: BACKEND_URL, summary, results }, null, 2));
  if (process.env.S5_VERIFY_OUT) {
    writeFileSync(process.env.S5_VERIFY_OUT, `${JSON.stringify({ runId, web: WEB_URL, backend: BACKEND_URL, summary, results }, null, 2)}\n`);
  }
  const failed = Object.entries(results).filter(([, value]) => !value.passed).map(([id]) => id);
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
