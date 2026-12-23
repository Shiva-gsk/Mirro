import { createReadStream, existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { build as viteBuild } from "vite";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, "dist");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

export async function buildOfflineApp() {
  await viteBuild({
    root: HERE,
    configFile: false,
    logLevel: "warn",
    build: {
      outDir: DIST,
      emptyOutDir: true,
      target: "es2022",
      chunkSizeWarningLimit: 5000,
      rollupOptions: {
        input: {
          offline: path.join(HERE, "offline.html"),
        },
      },
    },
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
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
          ];
  return candidates.find((candidate) => existsSync(candidate));
}

export async function launchBrowser() {
  const executablePath = findBrowserExecutable();
  return chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    // Playwright's route.fulfill() serves the offline app shell without a real
    // network response, which makes Chromium treat the document as a public
    // source and block the real loopback WebSocket via Local Network Access.
    // The WebSocket, IndexedDB and reconnect behavior remain real; only the
    // browser's local-network address-space check is disabled for the spike.
    args: [
      "--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessRespectPreflightResults,PrivateNetworkAccessSendPreflights,BlockInsecurePrivateNetworkRequests",
    ],
  });
}

function distFileForPath(pathname) {
  const relative = pathname === "/" ? "offline.html" : pathname.replace(/^\/+/, "");
  const filePath = path.resolve(DIST, relative);
  const relativeToDist = path.relative(DIST, filePath);
  if (relativeToDist.startsWith("..") || path.isAbsolute(relativeToDist)) {
    return null;
  }
  return filePath;
}

export function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = createServer(async (request, response) => {
      try {
        const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
        const pathname = decodeURIComponent(requestUrl.pathname);
        if (pathname === "/favicon.ico") {
          response.writeHead(204).end();
          return;
        }
        const filePath = distFileForPath(pathname);
        if (!filePath) {
          response.writeHead(403).end("forbidden");
          return;
        }
        const fileStat = await stat(filePath).catch(() => null);
        if (!fileStat?.isFile()) {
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

export function spikePageUrl(baseUrl, { wsUrl, boardId, token, role }) {
  const url = new URL("/offline.html", baseUrl);
  url.searchParams.set("ws", wsUrl);
  url.searchParams.set("board", boardId);
  url.searchParams.set("token", token);
  url.searchParams.set("role", role);
  return url.toString();
}

export async function openSpikePage(context, baseUrl, params) {
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(spikePageUrl(baseUrl, params), { waitUntil: "load", timeout: 30_000 });
  await page.waitForFunction(() => window.__spike?.ready === true, null, { timeout: 15_000 });
  return { page, pageErrors };
}

/**
 * Reloads the already-loaded offline page while the browser network is offline.
 * Static app files are fulfilled from the built dist directory, simulating a
 * cached app shell; IndexedDB, WebSocket offline state and network errors are real.
 */
export async function reloadPageWithCachedShell(context, page, baseUrl) {
  const origin = new URL(baseUrl).origin;
  await context.route("**/*", async (route) => {
    const requestUrl = new URL(route.request().url());
    if (requestUrl.origin !== origin) {
      await route.continue();
      return;
    }
    const pathname = decodeURIComponent(requestUrl.pathname);
    if (pathname === "/favicon.ico") {
      await route.fulfill({ status: 204, body: "" });
      return;
    }
    const filePath = distFileForPath(pathname);
    if (!filePath) {
      await route.fulfill({ status: 403, body: "forbidden" });
      return;
    }
    try {
      const body = await readFile(filePath);
      await route.fulfill({
        status: 200,
        contentType: MIME_TYPES[path.extname(filePath)] ?? "application/octet-stream",
        headers: { "Cache-Control": "no-store" },
        body,
      });
    } catch {
      await route.fulfill({ status: 404, body: "not found" });
    }
  });
  try {
    await page.reload({ waitUntil: "load", timeout: 30_000 });
    await page.waitForFunction(() => window.__spike?.ready === true, null, { timeout: 15_000 });
  } finally {
    await context.unroute("**/*");
  }
}

export function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function waitFor(predicate, { timeout = 10_000, interval = 25, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await predicate();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  const suffix = lastError ? ` (last error: ${lastError.message})` : "";
  throw new Error(`Timed out after ${timeout} ms waiting for ${label}${suffix}`);
}

export async function pageState(page) {
  return page.evaluate(() => window.__spike.getState());
}

export async function waitPageState(page, predicate, { label = "page state", ...options } = {}) {
  return waitFor(async () => {
    const state = await pageState(page);
    return predicate(state) ? state : false;
  }, { label, ...options });
}

export function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}
