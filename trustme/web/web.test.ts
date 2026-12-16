// Headless browser test of Trustme's web shell against a fake Trustme daemon. The daemon serves the
// built site same-origin, the contract's /trustme/bootstrap.json (INTERFACES.md §2) and an encrypted
// /ws/e2ee route that speaks the real Noise handshake and server_info exchange. A headless browser
// loads the page in a phone viewport; the test checks that the shell saves the host, completes the
// encrypted route with the noble primitives (no plaintext /ws fallback), lists the agent the daemon
// answers trustme.agents.list with and registers its PWA pieces (manifest, icons, service worker and theme).
import { expect, test } from "bun:test";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
import { buildTrustmeWeb, type TrustmeWebManifest } from "./build.mjs";

const SERVER_ID = "test-trustme-host";
const HOSTNAME = "trustme-test-host";
const DAEMON_VERSION = "0.1.0";
const PERSON = { id: "alex", name: "Alex", seesAll: true };
const AGENT = {
  directory: "/srv/agents/garden",
  name: "Garden Planner",
  private: false,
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
  type?: unknown;
  requestId?: unknown;
  clientSentAt?: unknown;
  message?: { type?: unknown; requestId?: unknown; path?: unknown };
}

interface PageSnapshot {
  title: string;
  ready: string;
  width: number;
  innerWidth: number;
  body: string;
  manifest: TrustmeWebManifest | null;
  sw: Array<{ scriptURL: string; scope: string }> | string;
  themeColor: string | null;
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
    const message = JSON.parse(String(event.data)) as CdpMessage;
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
      relative === "" || relative === "index.html" || relative === "sw.js"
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
    const message = JSON.parse(frame) as WireMessage;
    if (message.type === "hello") {
      state.hellos.push(message as unknown as Record<string, unknown>);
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
        handleDaemonMessage(ws as unknown as DaemonSocket, raw, keyPair, state, publicKey);
      },
      close(ws, code, reason) {
        (ws as unknown as DaemonSocket).data.channel?.close();
        state.closed.push({ code, reason });
      },
    },
  });
}

interface BrowserProcess {
  kill(signal?: "SIGKILL" | "SIGTERM"): void;
  readonly exited: Promise<number>;
}

async function launchBrowser(
  executable: string,
  tempRoot: string,
): Promise<{ browser: BrowserProcess; cdp: Cdp }> {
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
    "--hide-scrollbars",
    "--window-size=390,844",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "about:blank",
  ];
  const spawned = Bun.spawn([executable, ...args], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  const browser = spawned as unknown as BrowserProcess;
  const stderr = (spawned as unknown as { stderr?: unknown }).stderr;
  if (!(stderr instanceof ReadableStream)) throw new Error("browser stderr is unavailable");
  const reader = stderr.getReader();
  const decoder = new TextDecoder();
  let browserLog = "";
  let devtoolsUrl: string | null = null;
  // A cold Chrome start under gate load can be slow to print its DevTools line.
  const deadline = Date.now() + 60_000;
  // One read stays pending until it returns: a read dropped when the 200 ms timer wins still takes the
  // next chunk, so a Chrome slower than 200 ms to print lost its DevTools line (the gate's flake).
  let pending = reader.read();
  while (!devtoolsUrl && Date.now() < deadline) {
    const chunk = await Promise.race([pending, Bun.sleep(200).then(() => undefined)]);
    if (!chunk) continue;
    if (chunk.done) break;
    browserLog += decoder.decode(chunk.value, { stream: true });
    pending = reader.read();
    const match = /DevTools listening on (ws:\/\/\S+)/.exec(browserLog);
    if (match) devtoolsUrl = match[1];
  }
  if (!devtoolsUrl) throw new Error(`browser did not expose DevTools: ${browserLog.slice(-2000)}`);
  // Keep draining the diagnostics so the browser's pipe cannot block.
  void (async () => {
    try {
      for (let next = await pending; !next.done; next = await reader.read());
    } catch {}
  })();
  const debugPort = new URL(devtoolsUrl).port;
  const targetResponse = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, {
    method: "PUT",
  });
  if (!targetResponse.ok) throw new Error(`CDP target creation failed (${targetResponse.status})`);
  const target = (await targetResponse.json()) as { webSocketDebuggerUrl: string };
  const cdp = await connectCdp(target.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  return { browser, cdp };
}

async function stopBrowser(browser: BrowserProcess | null): Promise<void> {
  if (!browser) return;
  try {
    browser.kill();
  } catch {}
  await Promise.race([browser.exited, Bun.sleep(2000)]);
  try {
    browser.kill("SIGKILL");
  } catch {}
}

function readPage(cdp: Cdp): Promise<PageSnapshot> {
  return evaluate<PageSnapshot>(
    cdp,
    `(async () => {
      const link = document.querySelector('link[rel="manifest"]');
      const manifest = link ? await (await fetch(link.href)).json().catch(() => null) : null;
      const sw = navigator.serviceWorker
        ? await navigator.serviceWorker.getRegistrations().then((list) => list.map((r) => ({ scriptURL: r.active?.scriptURL ?? r.installing?.scriptURL ?? r.waiting?.scriptURL ?? "", scope: r.scope }))).catch((e) => String(e))
        : "unsupported";
      return {
        title: document.title,
        ready: document.readyState,
        width: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        body: document.body.innerText,
        manifest,
        sw,
        themeColor: document.querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? null,
        appleIcon: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href") ?? null,
        agentShown: document.body.innerText.includes(${JSON.stringify(AGENT.name)}),
      };
    })()`,
  );
}

test("the Trustme web shell reads its bootstrap, connects over /ws/e2ee and registers its PWA", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "trustme-web-test-"));
  const siteDir = join(tempRoot, "site");
  let browser: BrowserProcess | null = null;
  let server: ReturnType<typeof Bun.serve> | null = null;
  let cdp: Cdp | null = null;
  try {
    // 1. Build the real Trustme web package (Trustme manifest + NSH web output + sw.js).
    await buildTrustmeWeb({ out: siteDir });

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
    const hello = state.hellos[0]!;
    expect(state.plainSockets).toBe(0);
    expect(state.rejected).toEqual([]);
    expect(state.bootstrapRequests).toBeGreaterThanOrEqual(1);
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
      start_url: "/",
      scope: "/",
      background_color: "#1b1c1e",
      theme_color: "#1a73e8",
    });
    const sizes = (page.manifest?.icons ?? []).map((icon) => icon.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    expect(page.themeColor).toBe("#1a73e8");
    expect(page.appleIcon).toMatch(/^\/icons\/180\./);
    expect(Array.isArray(page.sw)).toBe(true);
    const registration = (page.sw as Array<{ scriptURL: string; scope: string }>).find((entry) =>
      entry.scriptURL.endsWith("/sw.js"),
    );
    expect(registration?.scriptURL).toBe(origin + "/sw.js");
    expect(registration?.scope).toBe(origin + "/");
    expect(state.requests).toContain("/sw.js");
    expect(state.requests).toContain("/trustme-pwa.js");
    expect(page.body).toContain("Here's what's happening across your agents today.");
    expect(page.body).not.toMatch(/could not read its bootstrap/i);
    expect(page.body).not.toContain("Could not load agents");
    expect(state.agentLists).toBeGreaterThanOrEqual(1);
    // Phone browser first: no horizontal overflow at 390 px.
    expect(page.width).toBeLessThanOrEqual(page.innerWidth);
    expect(page.innerWidth).toBe(390);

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
  } finally {
    try {
      cdp?.close();
    } catch {}
    await stopBrowser(browser);
    try {
      server?.stop(true);
    } catch {}
    await rm(tempRoot, { recursive: true, force: true });
  }
}, 180_000);
