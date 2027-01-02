// Headless browser test of Trustme's web shell against a fake Trustme daemon. The daemon serves the
// built site same-origin, the contract's /trustme/bootstrap.json and an encrypted
// /ws/e2ee route that speaks the real Noise handshake and server_info exchange. A headless browser
// loads the page in a phone viewport; the test checks that the shell saves the host, completes the
// encrypted route with the noble primitives (no plaintext /ws fallback), lists the agent the daemon
// answers trustme.agents.list with and registers its PWA pieces (manifest, icons, service worker and theme). The fake
// daemon stands behind a fake Access that sends every request without its cookie to a sign-in page, so the manifest,
// icons and worker are shown to load for a signed-in person, and Chrome's own manifest and installability checks pass.
import { expect, test } from "bun:test";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import {
  acceptE2eeHandshake,
  encodeDaemonPublicKey,
  generateE2eeKeyPair,
  type E2eeChannel,
  type E2eeKeyPair,
} from "@hoorse/client/e2ee";
import { nobleE2eePrimitives } from "@hoorse/client/e2ee/noble";
import type { TestProcess } from "../../test-utils/opencode-process";
import nshManifest from "../../packages/app/nsh.json";
import { startBrowser } from "./browser";
import { buildTrustmeWeb, type TrustmeWebManifest, WEB_COLORS } from "./build.mjs";

const SERVER_ID = "test-trustme-host";
/** The fake Access's session cookie and where it sends a request without it. */
const ACCESS_COOKIE = "CF_Authorization=household-member";
const ACCESS_SIGN_IN = "https://access.example.test/cdn-cgi/access/login";
const HOSTNAME = "trustme-test-host";
/** On the Dashboard with the host there or away. */
const DASHBOARD = "Coming up";
// The app connects only to a daemon of its own release.
const DAEMON_VERSION = nshManifest.version;
const PERSON = { id: "alex", name: "Alex" };
const AGENT = {
  directory: "/srv/agents/garden",
  name: "Garden Planner",
  sharedWith: [],
};
const AGENTS_LIST_PATH = "/api/rpc/opencode-improved/trustme.agents.list";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

interface WireMessage {
  [key: string]: unknown;
  type?: unknown;
  requestId?: unknown;
  clientSentAt?: unknown;
  message?: { type?: unknown; requestId?: unknown; path?: unknown };
}

interface PageSnapshot {
  title: string;
  manifestCredentials: string | null;
  appleIcons: string[];
  appleTags: Record<string, string | null>;
  ready: string;
  width: number;
  innerWidth: number;
  body: string;
  manifest: TrustmeWebManifest | null;
  sw: Array<{ scriptURL: string; scope: string }> | string;
  themeColor: string | null;
  /** The header's menu button, in CSS px (null before the shell paints). */
  menuButton: { x: number; y: number; width: number; height: number } | null;
  appleIcon: string | null;
  agentShown: boolean;
}

function browserCandidates(): string[] {
  const candidates: string[] = [];
  for (const key of ["TRUSTME_WEB_BROWSER", "CHROME_BIN", "CHROME_PATH", "HOORSE_WEB_BROWSER"]) {
    const value = process.env[key];
    if (value) candidates.push(value);
  }
  const caches = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(homedir(), "Library/Caches/ms-playwright"),
    join(homedir(), ".cache/ms-playwright"),
  ].filter((value): value is string => !!value);
  for (const cache of caches) {
    if (!existsSync(cache)) continue;
    const dirs = readdirSync(cache)
      .filter((name) => name.startsWith("chromium_headless_shell-") || name.startsWith("chromium-"))
      .sort((a, b) => b.localeCompare(a));
    for (const dir of dirs) {
      const base = join(cache, dir);
      for (const sub of readdirSync(base)) {
        const root = join(base, sub);
        if (!statSync(root).isDirectory()) continue;
        if (sub.startsWith("chrome-headless-shell-")) {
          candidates.push(join(root, "chrome-headless-shell"));
        }
        candidates.push(join(root, "chrome"), join(root, "headless_shell"));
      }
    }
  }
  candidates.push(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  );
  for (const binary of ["chrome-headless-shell", "google-chrome", "chromium", "chrome"]) {
    const found = Bun.which(binary);
    if (found) candidates.push(found);
  }
  return [...new Set(candidates)].filter((path) => existsSync(path));
}

interface FakeDaemonState {
  handshake: number;
  hellos: Array<Record<string, unknown>>;
  pings: number;
  plainSockets: number;
  rejected: string[];
  closed: Array<{ code: number; reason: string }>;
  bootstrapRequests: number;
  agentLists: number;
  staticMisses: string[];
  requests: string[];
  /** Requests Access turned away for want of its cookie. */
  refused: string[];
  /** Cloudflare with the host's tunnel down: every request gets 530. */
  tunnelDown: boolean;
  /** Navigations answered 530, with whether each came as the worker's navigation preload. */
  downNavigations: string[];
}

interface CdpEvents {
  exceptions: string[];
  consoleErrors: string[];
}

interface CdpEventParams {
  exceptionDetails?: { exception?: { description?: string }; text?: string };
  type?: string;
  args?: Array<{ value?: unknown; description?: string }>;
}

interface CdpMessage {
  id?: number;
  result?: unknown;
  error?: { message?: string };
  method?: string;
  params?: CdpEventParams;
}

interface Cdp {
  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  close(): void;
  events: CdpEvents;
}

function recordCdpEvent(message: CdpMessage, events: CdpEvents): void {
  if (message.method === "Runtime.exceptionThrown") {
    const details = message.params?.exceptionDetails;
    events.exceptions.push(details?.exception?.description ?? details?.text ?? "unknown exception");
    return;
  }
  if (message.method !== "Runtime.consoleAPICalled" || message.params?.type !== "error") return;
  const args = message.params.args ?? [];
  events.consoleErrors.push(
    args
      .map((arg) =>
        typeof arg.value === "string" ? arg.value : (arg.description ?? JSON.stringify(arg)),
      )
      .join(" "),
  );
}

async function connectCdp(webSocketDebuggerUrl: string): Promise<Cdp> {
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise<void>((resolveOpen, rejectOpen) => {
    const timer = setTimeout(() => rejectOpen(new Error("CDP socket did not open")), 10_000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolveOpen();
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      rejectOpen(new Error("CDP socket failed to open"));
    });
  });
  let nextId = 1;
  const pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const events: CdpEvents = { exceptions: [], consoleErrors: [] };
  ws.addEventListener("message", (event) => {
    const message: CdpMessage = JSON.parse(String(event.data));
    if (message.id === undefined) {
      recordCdpEvent(message, events);
      return;
    }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error(message.error.message ?? "CDP error"));
    else waiter.resolve(message.result);
  });
  const send = <T = unknown>(method: string, params: Record<string, unknown> = {}) =>
    new Promise<T>((resolveCall, rejectCall) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectCall(new Error(`CDP ${method} timed out`));
      }, 15_000);
      pending.set(id, {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Chrome answers with the shape the caller names; this test helper is the boundary
        resolve: (value) => resolveCall(value as T),
        reject: rejectCall,
        timer,
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { send, close: () => ws.close(), events };
}

interface EvaluateResult {
  result?: { value?: unknown };
  exceptionDetails?: { exception?: { description?: string }; text?: string };
}

async function evaluate<T>(cdp: Cdp, expression: string): Promise<T> {
  const result = await cdp.send<EvaluateResult>("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result?.exceptionDetails) {
    const description =
      result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
    throw new Error(`page evaluation failed: ${description ?? "unknown error"}`);
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the page's value has the shape the caller names; this test helper is the boundary
  return result?.result?.value as T;
}

async function waitFor<T>(
  what: string,
  read: () => T | Promise<T>,
  accept: (value: T) => boolean,
  timeoutMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T | undefined;
  while (Date.now() < deadline) {
    last = await read();
    if (accept(last)) return last;
    await Bun.sleep(150);
  }
  throw new Error(`timed out waiting for ${what}; last value: ${JSON.stringify(last)}`);
}

function serveStatic(
  siteDir: string,
  request: Request,
  path: string,
  state: FakeDaemonState,
): Promise<Response> | Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405 });
  }
  let relative: string;
  try {
    relative = decodeURIComponent(path).replace(/^\/+/, "");
  } catch {
    return new Response("Bad path", { status: 400 });
  }
  let file = resolve(siteDir, relative || "index.html");
  if (!file.startsWith(siteDir + sep)) return new Response("Forbidden", { status: 403 });
  if (!existsSync(file) || !statSync(file).isFile()) {
    // SPA routes fall back to index.html, as the Trustme daemon's static route does.
    if (!extname(relative)) file = join(siteDir, "index.html");
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    state.staticMisses.push(path);
    return new Response("Not found", { status: 404 });
  }
  const headers: Record<string, string> = {
    "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
    "cache-control":
      // As the Trustme daemon sends them (trustme/daemon/http.ts).
      relative === "" ||
      relative === "index.html" ||
      relative === "sw.js" ||
      relative === "manifest.webmanifest"
        ? "no-cache"
        : "public, max-age=31536000, immutable",
  };
  return readFile(file).then(
    (bytes) => new Response(request.method === "HEAD" ? null : bytes, { headers }),
  );
}

interface DaemonSocket {
  data: { channel: E2eeChannel | null };
  send(data: string | Uint8Array): unknown;
  close(code?: number, reason?: string): void;
}

type SendRecord = (channel: E2eeChannel, value: unknown) => Uint8Array;

function handleDaemonRecord(
  ws: DaemonSocket,
  raw: string | Buffer,
  channel: E2eeChannel,
  state: FakeDaemonState,
  publicKey: string,
  sendJson: SendRecord,
): void {
  const send = (value: unknown) => ws.send(sendJson(channel, value));
  const sendSession = (message: unknown) => send({ type: "session", message });
  try {
    if (typeof raw === "string") {
      state.rejected.push("plaintext record on encrypted socket");
      ws.close(1011, "e2ee_record_rejected");
      return;
    }
    const frame = channel.open(new Uint8Array(raw));
    if (typeof frame !== "string") {
      state.rejected.push("unexpected binary record");
      ws.close(1011, "e2ee_record_rejected");
      return;
    }
    const message: WireMessage = JSON.parse(frame);
    if (message.type === "hello") {
      state.hellos.push(message);
      sendSession({
        type: "status",
        payload: {
          status: "server_info",
          serverId: SERVER_ID,
          hostname: HOSTNAME,
          version: DAEMON_VERSION,
          permissions: [],
          e2eePublicKey: publicKey,
        },
      });
      return;
    }
    if (message.type === "ping") {
      if (typeof message.requestId === "string" && typeof message.clientSentAt === "number") {
        const now = Date.now();
        sendSession({
          type: "pong",
          payload: {
            requestId: message.requestId,
            clientSentAt: message.clientSentAt,
            serverReceivedAt: now,
            serverSentAt: now,
          },
        });
      } else {
        send({ type: "pong" });
      }
      state.pings += 1;
    }
    const call = message.type === "session" ? message.message : undefined;
    if (call?.type === "opencode.call.request" && call.path === AGENTS_LIST_PATH) {
      state.agentLists += 1;
      sendSession({
        type: "opencode.call.response",
        payload: {
          requestId: call.requestId,
          status: 200,
          headers: { "content-type": "application/json" },
          body: { encoding: "json", data: { output: { agents: [AGENT] } } },
          error: null,
        },
      });
    }
    // Other RPCs are outside this test's scope; the shell renders its loading state for them.
  } catch (error) {
    state.rejected.push(`record: ${error instanceof Error ? error.message : String(error)}`);
    ws.close(1011, "e2ee_record_rejected");
  }
}

function handleDaemonMessage(
  ws: DaemonSocket,
  raw: string | Buffer,
  keyPair: E2eeKeyPair,
  state: FakeDaemonState,
  publicKey: string,
): void {
  const sendJson: SendRecord = (channel, value) => channel.seal(JSON.stringify(value));
  const data = ws.data;
  if (data.channel) {
    handleDaemonRecord(ws, raw, data.channel, state, publicKey, sendJson);
    return;
  }
  if (typeof raw === "string") {
    state.rejected.push("plaintext handshake frame");
    ws.close(1008, "e2ee_handshake_failed");
    return;
  }
  try {
    const accepted = acceptE2eeHandshake(keyPair, new Uint8Array(raw), nobleE2eePrimitives);
    data.channel = accepted.channel;
    state.handshake += 1;
    ws.send(accepted.message2);
  } catch (error) {
    state.rejected.push(`handshake: ${error instanceof Error ? error.message : String(error)}`);
    ws.close(1008, "e2ee_handshake_failed");
  }
}

function startFakeDaemon(
  siteDir: string,
  keyPair: E2eeKeyPair,
  publicKey: string,
  state: FakeDaemonState,
) {
  return Bun.serve<{ channel: E2eeChannel | null }>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, srv) {
      const url = new URL(request.url);
      const path = url.pathname;
      state.requests.push(path);
      // Cloudflare Access in front of the daemon: without its cookie every path, the manifest, icons and worker
      // included, is sent to the sign-in page.
      if (!(request.headers.get("cookie") ?? "").split(/;\s*/).includes(ACCESS_COOKIE)) {
        state.refused.push(path);
        return new Response(null, { status: 302, headers: { Location: ACCESS_SIGN_IN } });
      }
      if (state.tunnelDown) {
        if (request.headers.get("sec-fetch-mode") === "navigate") {
          const preload = request.headers.get("service-worker-navigation-preload") === "true";
          state.downNavigations.push(`${path} ${preload ? "preload" : "direct"}`);
        }
        return new Response("error code: 1033", { status: 530 });
      }
      if (path === "/trustme/bootstrap.json") {
        state.bootstrapRequests += 1;
        return Response.json({
          serverId: SERVER_ID,
          e2eePublicKey: publicKey,
          daemonVersion: DAEMON_VERSION,
          me: PERSON,
        });
      }
      if (path === "/ws/e2ee") {
        if (srv.upgrade(request, { data: { channel: null } })) return undefined;
        state.rejected.push("upgrade_failed");
        return new Response("WebSocket upgrade failed", { status: 400 });
      }
      if (path === "/ws") {
        state.plainSockets += 1;
        return new Response("Only the encrypted route is available", { status: 403 });
      }
      return serveStatic(siteDir, request, path, state);
    },
    websocket: {
      open() {},
      message(ws, raw) {
        handleDaemonMessage(ws, raw, keyPair, state, publicKey);
      },
      close(ws, code, reason) {
        ws.data.channel?.close();
        state.closed.push({ code, reason });
      },
    },
  });
}

async function launchBrowser(
  executable: string,
  tempRoot: string,
): Promise<{ browser: TestProcess; cdp: Cdp }> {
  const profileDir = join(tempRoot, "profile");
  const headlessShell = executable.toLowerCase().includes("headless-shell");
  const args = [
    ...(headlessShell ? [] : ["--headless=new"]),
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-extensions",
    // A full Chrome on a Mac otherwise waits on the login keychain, which a build host's session may not unlock.
    "--use-mock-keychain",
    "--hide-scrollbars",
    "--window-size=390,844",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "about:blank",
  ];
  const { browser, devtoolsUrl } = await startBrowser(executable, args, tempRoot);
  const debugPort = new URL(devtoolsUrl).port;
  const targetResponse = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, {
    method: "PUT",
  });
  if (!targetResponse.ok) throw new Error(`CDP target creation failed (${targetResponse.status})`);
  const target: { webSocketDebuggerUrl: string } = await targetResponse.json();
  const cdp = await connectCdp(target.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  return { browser, cdp };
}

async function stopBrowser(browser: TestProcess | null): Promise<void> {
  await browser?.stop();
}

function readPage(cdp: Cdp): Promise<PageSnapshot> {
  return evaluate<PageSnapshot>(
    cdp,
    `(async () => {
      const link = document.querySelector('link[rel="manifest"]');
      const meta = (name) => document.querySelector('meta[name="' + name + '"]')?.getAttribute("content") ?? null;
      const manifest = link ? await (await fetch(link.href)).json().catch(() => null) : null;
      const sw = navigator.serviceWorker
        ? await navigator.serviceWorker.getRegistrations().then((list) => list.map((r) => ({ scriptURL: r.active?.scriptURL ?? r.installing?.scriptURL ?? r.waiting?.scriptURL ?? "", scope: r.scope }))).catch((e) => String(e))
        : "unsupported";
      return {
        title: document.title,
        manifestCredentials: link?.getAttribute("crossorigin") ?? null,
        appleIcons: Array.from(document.querySelectorAll('link[rel="apple-touch-icon"]')).map((icon) => (icon.getAttribute("sizes") ?? "default") + " " + icon.getAttribute("href")),
        appleTags: Object.fromEntries(["apple-mobile-web-app-capable", "apple-mobile-web-app-title", "apple-mobile-web-app-status-bar-style", "mobile-web-app-capable", "application-name"].map((name) => [name, meta(name)])),
        ready: document.readyState,
        width: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        body: document.body.innerText,
        manifest,
        sw,
        themeColor: document.querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? null,
        menuButton: (() => { const r = document.querySelector('[aria-label="Open menu"]')?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; })(),
        appleIcon: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href") ?? null,
        agentShown: document.body.innerText.includes(${JSON.stringify(AGENT.name)}),
      };
    })()`,
  );
}

test("the Trustme web shell reads its bootstrap, connects over /ws/e2ee and registers its PWA", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "trustme-web-test-"));
  const siteDir = join(tempRoot, "site");
  let browser: TestProcess | null = null;
  let server: ReturnType<typeof Bun.serve> | null = null;
  let cdp: Cdp | null = null;
  try {
    // 1. Build the real Trustme web package (Trustme manifest + NSH web output + sw.js).
    await buildTrustmeWeb({ out: siteDir });

    // The page starts the bootstrap read itself, ahead of its own blocking script, and hints the player's files.
    const index = await readFile(join(siteDir, "index.html"), "utf8");
    const earlyTag = index.search(
      /<script async src="\/trustme-early\.[0-9a-f]{10}\.js"><\/script>/,
    );
    expect(earlyTag).toBeGreaterThan(-1);
    expect(earlyTag).toBeLessThan(index.indexOf("nsh-prefetch"));
    expect(index).toMatch(/<link rel="modulepreload" href="\/browser\.[0-9a-f]{10}\/runtime\.js">/);
    // The first paint doesn't wait for the player's files: the stylesheet and the blocking scripts come ahead of the
    // fifty hints, and the page's colour (Trustme Dark, not the stylesheet's black) follows the stylesheet.
    const firstHint = index.indexOf('<link rel="modulepreload" href="/browser.');
    expect(firstHint).toBeGreaterThan(-1);
    expect(index.indexOf("nsh-prefetch")).toBeLessThan(firstHint);
    expect(index.indexOf('<link rel="stylesheet"')).toBeLessThan(firstHint);
    expect(index.indexOf("trustme-theme.")).toBeLessThan(firstHint);
    expect(index).toMatch(
      new RegExp(
        `<link rel="stylesheet"[^>]*>\\s*<style>html, body \\{ background: ${WEB_COLORS.background}; color: ${WEB_COLORS.foreground}; \\}</style>`,
      ),
    );
    expect(index).toMatch(
      /<link rel="preload" as="script" crossorigin href="\/browser\.[0-9a-f]{10}\/bootstrap\.js">/,
    );

    const keyPair = generateE2eeKeyPair(nobleE2eePrimitives);
    const publicKey = encodeDaemonPublicKey(keyPair.publicKey);
    const state: FakeDaemonState = {
      handshake: 0,
      hellos: [],
      pings: 0,
      plainSockets: 0,
      rejected: [],
      closed: [],
      bootstrapRequests: 0,
      agentLists: 0,
      staticMisses: [],
      requests: [],
      refused: [],
      tunnelDown: false,
      downNavigations: [],
    };

    // 2. The fake Trustme daemon: static site, bootstrap JSON and the encrypted route.
    server = startFakeDaemon(siteDir, keyPair, publicKey, state);
    const origin = `http://127.0.0.1:${server.port}`;

    // 3. Launch a headless browser with remote debugging on a private profile.
    const executable = browserCandidates()[0];
    if (!executable) {
      throw new Error(
        "No headless Chrome/Chromium found; set TRUSTME_WEB_BROWSER to a Chrome binary",
      );
    }
    const launched = await launchBrowser(executable, tempRoot);
    browser = launched.browser;
    cdp = launched.cdp;
    const pageCdp = launched.cdp;
    // A household member signed in to Access: the browser holds its cookie for the origin.
    await pageCdp.send("Network.setCookie", {
      name: ACCESS_COOKIE.split("=")[0],
      value: ACCESS_COOKIE.split("=")[1],
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    });
    await pageCdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await pageCdp.send("Page.navigate", { url: origin + "/" });

    // 4. The fake daemon sees the Noise handshake and the Access-admitted hello; server_info goes back.
    await waitFor(
      "the daemon hello over the encrypted route",
      () => state,
      (s) => s.handshake >= 1 && s.hellos.length >= 1,
    );
    const hello = state.hellos[0];
    expect(state.plainSockets).toBe(0);
    expect(state.rejected).toEqual([]);
    // One read: the page's own, which the app takes instead of asking again.
    expect(state.bootstrapRequests).toBe(1);
    expect(state.requests.some((path) => /^\/trustme-early\.[0-9a-f]{10}\.js$/.test(path))).toBe(
      true,
    );
    expect(hello.type).toBe("hello");
    expect(hello.protocolVersion).toBe(2);
    expect("auth" in hello).toBe(false);
    expect(typeof hello.clientId).toBe("string");

    // 5. The shell saved the daemon as its encrypted primary host (serverId, same-origin ws URL, pinned key).
    const storageText = await waitFor(
      "the saved host in web storage",
      () =>
        evaluate<string>(
          pageCdp,
          `JSON.stringify(Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => { const key = localStorage.key(i); return [key, localStorage.getItem(key)]; })))`,
        ),
      (text) => text.includes(SERVER_ID) && text.includes(publicKey),
    );
    expect(storageText).toContain(SERVER_ID);
    expect(storageText).toContain(`ws://127.0.0.1:${server.port}/ws`);
    expect(storageText).toContain(publicKey);
    expect(storageText).toContain("Trustme");

    // 6. The page is the Trustme PWA, lists the daemon's agent and registered /sw.js; it fits the phone viewport.
    const page = await waitFor(
      "the Trustme page to settle",
      () => readPage(pageCdp),
      (value) =>
        value.ready === "complete" &&
        value.agentShown &&
        !!value.manifest &&
        (Array.isArray(value.sw)
          ? value.sw.some((entry) => entry.scriptURL.endsWith("/sw.js"))
          : false),
    );
    expect(page.title).toBe("Trustme");
    expect(page.manifest).toMatchObject({
      id: "com.ragokan.trustme.nsh",
      name: "Trustme",
      short_name: "Trustme",
      description: "Your agents, in one place.",
      start_url: "/",
      scope: "/",
      display: "standalone",
      background_color: WEB_COLORS.background,
      // The browser's bars (status bar, navigation bar) take the page's surface, not the accent blue.
      theme_color: WEB_COLORS.background,
    });
    // Trustme Dark's colours, from the theme the app is built with.
    expect(WEB_COLORS).toEqual({ background: "#151618", foreground: "#dfddda", accent: "#1a73e8" });
    const icons = page.manifest?.icons ?? [];
    for (const icon of icons)
      expect(icon.src).toMatch(/^\/icons\/(icon|maskable)-\d+\.[0-9a-f]{10}\.png$/);
    expect(icons.filter((icon) => icon.purpose === "any").map((icon) => icon.sizes)).toEqual(
      [48, 72, 96, 120, 128, 144, 152, 167, 180, 192, 256, 384, 512].map(
        (size) => `${size}x${size}`,
      ),
    );
    expect(icons.filter((icon) => icon.purpose === "maskable").map((icon) => icon.sizes)).toEqual([
      "192x192",
      "512x512",
    ]);
    expect(page.themeColor).toBe(WEB_COLORS.background);
    // The manifest is asked for with the Access cookie; iPhone and iPad get their icons, name and status bar.
    expect(page.manifestCredentials).toBe("use-credentials");
    expect(page.appleIcon).toMatch(/^\/icons\/icon-180\.[0-9a-f]{10}\.png$/);
    expect(page.appleIcons.map((icon) => icon.split(" /icons/")[0])).toEqual([
      "default",
      "167x167",
      "152x152",
      "120x120",
    ]);
    expect(page.appleTags).toEqual({
      "apple-mobile-web-app-capable": "yes",
      "apple-mobile-web-app-title": "Trustme",
      "apple-mobile-web-app-status-bar-style": "black",
      "mobile-web-app-capable": "yes",
      "application-name": "Trustme",
    });
    // What a person or the installer reads, the title and the head's meta and link tags, never says Hoorse. (NSH's
    // embedded runtime config, shared by both builds and never shown, is left out.)
    const shown = await readFile(join(siteDir, "index.html"), "utf8");
    const tags = shown.match(/<title>[^<]*<\/title>|<(meta|link)\b[^>]*>/g) ?? [];
    expect(tags.length).toBeGreaterThan(10);
    expect(tags.join("\n")).not.toMatch(/hoorse/i);
    expect(await readFile(join(siteDir, "sw.js"), "utf8")).not.toMatch(/hoorse/i);
    expect(JSON.stringify(page.manifest)).not.toMatch(/hoorse/i);

    // Chrome reads the manifest without an error and finds nothing in the way of installing; Access let every
    // request through, the manifest, its icons and the worker included, because each carried the cookie.
    const appManifest = await pageCdp.send<{ url: string; errors: unknown[]; data?: string }>(
      "Page.getAppManifest",
    );
    expect(appManifest.url).toBe(origin + "/manifest.webmanifest");
    expect(appManifest.errors).toEqual([]);
    expect(JSON.parse(appManifest.data ?? "{}").name).toBe("Trustme");
    const installable = await pageCdp.send<{ installabilityErrors: unknown[] }>(
      "Page.getInstallabilityErrors",
    );
    expect(installable.installabilityErrors).toEqual([]);
    expect(state.refused).toEqual([]);
    // Without the cookie Access answers the manifest with its sign-in page: a manifest link without
    // crossorigin="use-credentials" asks that way, even from its own origin.
    const bare = await evaluate<string>(
      pageCdp,
      `fetch("/manifest.webmanifest", { credentials: "omit", redirect: "manual", cache: "no-store" }).then((r) => r.type)`,
    );
    expect(bare).toBe("opaqueredirect");
    expect(state.refused).toEqual(["/manifest.webmanifest"]);
    expect(Array.isArray(page.sw)).toBe(true);
    const registration = Array.isArray(page.sw)
      ? page.sw.find((entry) => entry.scriptURL.endsWith("/sw.js"))
      : undefined;
    expect(registration?.scriptURL).toBe(origin + "/sw.js");
    expect(registration?.scope).toBe(origin + "/");
    expect(state.requests).toContain("/sw.js");
    expect(state.requests).toContain("/trustme-pwa.js");
    expect(state.requests.some((path) => /^\/trustme-theme\.[0-9a-f]{10}\.js$/.test(path))).toBe(
      true,
    );
    expect(page.body).toContain("Nobody is waiting for you.");
    expect(page.body).not.toMatch(/could not read its bootstrap/i);
    expect(page.body).not.toContain("Could not load your helpers");
    expect(state.agentLists).toBeGreaterThanOrEqual(1);
    // Phone browser first: no horizontal overflow at 390 px.
    expect(page.width).toBeLessThanOrEqual(page.innerWidth);
    expect(page.innerWidth).toBe(390);
    // The header starts at the page's edge: a browser has no traffic lights, so no 78 pt gap before the menu button.
    expect(page.menuButton).not.toBeNull();
    expect(page.menuButton!.x).toBeLessThan(16);
    expect(page.menuButton!.width).toBeGreaterThanOrEqual(44);

    if (process.env.TRUSTME_WEB_SCREENSHOT) {
      const shot = await pageCdp.send<{ data: string }>("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      await Bun.write(process.env.TRUSTME_WEB_SCREENSHOT, Buffer.from(shot.data, "base64"));
    }
    expect(pageCdp.events.exceptions).toEqual([]);
    expect(pageCdp.events.consoleErrors.filter((line) => /\[trustme\]/i.test(line))).toEqual([]);
    // The host remains connected; the socket stays up after the exchange.
    await Bun.sleep(300);
    expect(state.closed).toEqual([]);
    expect(state.rejected).toEqual([]);

    // 7. Once the worker controls the page, it keeps the page: a load takes the kept page at once while the network's
    //    replaces it, so a deploy shows on the load after. With the host down the kept page still opens the app.
    const bodyText = () =>
      evaluate<string>(pageCdp, `document.body?.innerText ?? ""`).catch(() => "");
    const keptPage = () =>
      evaluate<string>(
        pageCdp,
        `caches.open("trustme-page-v1").then((cache) => cache.match("/")).then((page) => (page ? page.text() : ""))`,
      ).catch(() => "");
    const build = () =>
      evaluate<string>(
        pageCdp,
        `document.querySelector('meta[name="trustme-test-build"]')?.content ?? "first"`,
      ).catch(() => "");
    const reloadToDashboard = async (what: string) => {
      await pageCdp.send("Page.reload");
      await waitFor(what, bodyText, (text) => text.includes(DASHBOARD));
    };
    await waitFor(
      "the worker to control the page",
      () => evaluate<boolean>(pageCdp, "!!navigator.serviceWorker.controller"),
      Boolean,
    );
    await reloadToDashboard("the Dashboard through the worker");
    await waitFor("the kept page", keptPage, (text) => text.includes("trustme-early."));
    const site = join(siteDir, "index.html");
    const built = await readFile(site, "utf8");
    expect(built).toContain('<meta charset="utf-8">');
    await writeFile(
      site,
      built.replace(
        '<meta charset="utf-8">',
        '<meta charset="utf-8"><meta name="trustme-test-build" content="second">',
      ),
    );
    await reloadToDashboard("the Dashboard from the kept page");
    expect(await build()).toBe("first");
    await waitFor("the deploy kept", keptPage, (text) => text.includes("trustme-test-build"));
    await reloadToDashboard("the Dashboard on the deploy");
    expect(await build()).toBe("second");
    state.tunnelDown = true;
    await reloadToDashboard("the Dashboard with the host down");
    expect(await bodyText()).not.toContain("Can't reach Trustme");
    if (process.env.TRUSTME_WEB_SCREENSHOT) {
      const shot = await pageCdp.send<{ data: string }>("Page.captureScreenshot", {
        format: "png",
      });
      await Bun.write(
        process.env.TRUSTME_WEB_SCREENSHOT.replace(/\.png$/, "-host-down.png"),
        Buffer.from(shot.data, "base64"),
      );
    }
    // The worker's navigation preload asked the network, which kept the kept page.
    expect(state.downNavigations).toContain("/ preload");
    expect(await keptPage()).toContain("trustme-test-build");
    state.tunnelDown = false;
    await reloadToDashboard("the Dashboard with the host back");

    // 8. The browser's Back (an installed web app's system Back) closes the compact drawer before it leaves the page: the
    //    player hands the press to the app while it listens to Back, and a press nothing takes leaves.
    const bodyTextNow = () =>
      evaluate<string>(pageCdp, `document.body?.innerText ?? ""`).catch(() => "");
    const drawerOpen = () =>
      evaluate<boolean>(
        pageCdp,
        `(() => { const e = document.querySelector('[aria-label="Close sidebar"]'); return !!e && e.getBoundingClientRect().right > 0; })()`,
      );
    const press = async (x: number, y: number) => {
      for (const type of ["mousePressed", "mouseReleased"]) {
        await pageCdp.send("Input.dispatchMouseEvent", {
          type,
          x,
          y,
          button: "left",
          clickCount: 1,
        });
      }
    };
    const menu = (await readPage(pageCdp)).menuButton!;
    expect(await drawerOpen()).toBe(false);
    await press(menu.x + menu.width / 2, menu.y + menu.height / 2);
    await waitFor("the drawer to open", drawerOpen, Boolean);
    await evaluate(pageCdp, "history.back()").catch(() => undefined);
    await waitFor("Back to close the drawer", drawerOpen, (open) => !open);
    expect(await evaluate<string>(pageCdp, "location.pathname")).toBe("/");
    expect(await bodyTextNow()).toContain(DASHBOARD);
    // Nothing left to close: the next Back leaves the page, back to the blank tab it was opened from.
    await evaluate(pageCdp, "history.back()").catch(() => undefined);
    await waitFor(
      "the next Back to leave",
      () => evaluate<string>(pageCdp, "location.href").catch(() => ""),
      (href) => href === "about:blank",
    );

    const agentListsBefore = state.agentLists;
    // 9. Signed out (Access's cookie gone): the kept page opens, its bootstrap read is redirected, and the page drops it
    //    and loads again from the network, which sends the person to sign in. The app never starts on what it kept.
    await pageCdp.send("Network.deleteCookies", {
      name: ACCESS_COOKIE.split("=")[0],
      url: origin + "/",
    });
    state.refused.length = 0;
    await pageCdp.send("Page.navigate", { url: origin + "/" });
    const history = await waitFor(
      "Access's sign-in page",
      () =>
        pageCdp
          .send<{ currentIndex: number; entries: Array<{ url: string }> }>(
            "Page.getNavigationHistory",
          )
          // Mid-navigation (the page swaps to the sign-in origin) the page is briefly not attached: read again.
          .catch(() => ({ currentIndex: -1, entries: [] })),
      (value) => value.entries[value.currentIndex]?.url === ACCESS_SIGN_IN,
    );
    expect(history.entries[history.currentIndex].url).toBe(ACCESS_SIGN_IN);
    // The kept page's preload, its bootstrap read, then the navigation without a kept page.
    const navigations = state.refused.filter(
      (path) => path === "/" || path === "/trustme/bootstrap.json",
    );
    expect(navigations).toEqual(["/", "/trustme/bootstrap.json", "/"]);
    expect(state.agentLists).toBe(agentListsBefore);
  } finally {
    try {
      cdp?.close();
    } catch {}
    await stopBrowser(browser);
    try {
      await server?.stop(true);
    } catch {}
    await rm(tempRoot, { recursive: true, force: true });
  }
}, 180_000);
