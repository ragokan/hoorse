// The Trustme web shell's static scripts in small harnesses: the service worker's kept page, push and notification-click
// handling, with the built icon placeholders substituted, the early script's sign-in reload, and the theme script that
// paints the page before the app. The payload
// bounds here are the worker's own last guard; the daemon sends already bounded, redacted notifications.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";

const ORIGIN = "https://trustme.example.test";
const ICON_192 = "/icons/192.trustme.png";
const ICON_512 = "/icons/512.trustme.png";
const source = readFileSync(new URL("./static/sw.js", import.meta.url), "utf8")
  .replaceAll("__ICON_192__", ICON_192)
  .replaceAll("__ICON_512__", ICON_512)
  .replaceAll("__BACKGROUND__", "#1b1c1e")
  .replaceAll("__FOREGROUND__", "#dfdeda")
  .replaceAll("__ACCENT__", "#1a73e8");

interface NotificationOptions {
  body?: string;
  data?: Record<string, string>;
  icon?: string;
  badge?: string;
  tag?: string;
}

interface ShownNotification {
  title: string;
  options: NotificationOptions;
}

interface ClientRecord {
  url: string;
  focus(): Promise<void>;
  navigate?(url: string): Promise<void>;
  postMessage(message: unknown, targetOrigin?: string): void;
}

/** An opaque redirect, which no Response constructor makes: the worker reads only these fields from it. */
interface OpaqueRedirect {
  type: "opaqueredirect";
  status: 0;
  redirected: boolean;
  headers: Headers;
  clone(): OpaqueRedirect;
}

function opaqueRedirect(): OpaqueRedirect {
  return {
    type: "opaqueredirect",
    status: 0,
    redirected: false,
    headers: new Headers(),
    clone() {
      return this;
    },
  };
}

interface WorkerOptions {
  clients?: ClientRecord[];
  fetch?: (request: { url: string }) => Promise<Response | OpaqueRedirect>;
}

/** Cache Storage as the worker uses it; `stores` is what it holds. */
function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const store = (name: string) => {
    let entries = stores.get(name);
    if (!entries) stores.set(name, (entries = new Map()));
    return entries;
  };
  const api = {
    open: async (name: string) => ({
      match: async (key: string) => store(name).get(key)?.clone(),
      put: async (key: string, response: Response) => void store(name).set(key, response),
      delete: async (key: string) => store(name).delete(key),
    }),
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };
  return { stores, api };
}

const PAGE_CACHE = /const PAGE_CACHE = "([^"]+)"/.exec(source)![1];

interface PushData {
  json?: () => unknown;
  text?: () => string;
}

interface NotificationRecord {
  close(): void;
  data?: unknown;
}

function loadWorker(options: WorkerOptions = {}) {
  type Listener = (event: unknown) => void;
  const listeners = new Map<string, Listener>();
  const shown: ShownNotification[] = [];
  const opened: string[] = [];
  const preload: string[] = [];
  const self = {
    location: { origin: ORIGIN },
    addEventListener(type: string, listener: Listener) {
      listeners.set(type, listener);
    },
    skipWaiting() {},
    registration: {
      navigationPreload: {
        enable() {
          preload.push("enabled");
          return Promise.resolve();
        },
      },
      showNotification(title: string, notificationOptions: NotificationOptions) {
        shown.push({ title, options: notificationOptions });
        return Promise.resolve();
      },
    },
    clients: {
      claim: () => Promise.resolve(),
      matchAll: () => Promise.resolve(options.clients ?? []),
      openWindow(url: string) {
        opened.push(url);
        return Promise.resolve(null);
      },
    },
  };
  const fetchStub =
    options.fetch ?? (() => Promise.reject(new TypeError("no network in this test")));
  const caches = fakeCaches();
  compileFunction(source, ["self", "fetch", "caches"])(self, fetchStub, caches.api);
  /** The work a fetch event left running (keeping the network's page). */
  const pending: Promise<unknown>[] = [];
  const settled = async () => void (await Promise.all(pending.splice(0)));
  /** The kept page's text, or undefined. */
  const keptPage = () => caches.stores.get(PAGE_CACHE)?.get("/")?.clone().text();
  return { listeners, shown, opened, preload, caches, pending, settled, keptPage };
}

type Worker = ReturnType<typeof loadWorker>;

function pushEvent(data?: PushData) {
  const waits: Promise<unknown>[] = [];
  const event = { data, waitUntil: (promise: Promise<unknown>) => waits.push(promise) };
  return { event, waits };
}

function clickEvent(notification: NotificationRecord) {
  const waits: Promise<unknown>[] = [];
  const event = { notification, waitUntil: (promise: Promise<unknown>) => waits.push(promise) };
  return { event, waits };
}

/**
 * A fetch event of `mode` for `path`: what the worker answered with, or undefined when it let the request pass. An
 * answer that waits for the network more than a second fails the test.
 */
async function fetchEvent(
  worker: Worker,
  mode: string,
  preloadResponse?: Promise<Response | undefined>,
  path = "/h/srv/s/ses",
) {
  let answer: Promise<Response> | undefined;
  const event = {
    request: { mode, url: ORIGIN + path },
    preloadResponse: preloadResponse ?? Promise.resolve(undefined),
    respondWith: (response: Promise<Response>) => {
      answer = response;
    },
    waitUntil: (promise: Promise<unknown>) => worker.pending.push(promise),
  };
  worker.listeners.get("fetch")!(event);
  if (answer === undefined) return undefined;
  const answered = await Promise.race([answer, Bun.sleep(1000).then(() => "waited" as const)]);
  if (answered === "waited") throw new Error("The worker waited for the network.");
  return answered;
}

const htmlPage = (text: string) =>
  new Response(text, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });

/** A network that answers each request with the next of `answers`; the last repeats. */
function network(...answers: Array<() => Promise<Response | OpaqueRedirect>>) {
  let next = 0;
  return () => answers[Math.min(next++, answers.length - 1)]();
}

test("the worker lets every request but a navigation pass untouched", async () => {
  const worker = loadWorker({ fetch: () => Promise.reject(new Error("not asked")) });
  for (const mode of ["cors", "no-cors", "same-origin", "websocket"])
    expect(await fetchEvent(worker, mode)).toBeUndefined();
  // Activation turns on navigation preload, so a navigation doesn't wait for the worker to start, and drops the page
  // an earlier worker kept under another name.
  await (await worker.caches.api.open("trustme-page-v0")).put("/", htmlPage("old"));
  await (await worker.caches.api.open("other")).put("/", htmlPage("not ours"));
  const waits: Promise<unknown>[] = [];
  worker.listeners.get("activate")!({
    waitUntil: (promise: Promise<unknown>) => waits.push(promise),
  });
  await Promise.all(waits);
  expect(worker.preload).toEqual(["enabled"]);
  expect([...worker.caches.stores.keys()]).toEqual(["other"]);
});

test("a return visit gets the kept page at once, and the network's page replaces it, so a deploy shows on the next load", async () => {
  let release: (() => void) | undefined;
  const worker = loadWorker({
    fetch: network(
      async () => htmlPage("build 1"),
      () => new Promise((resolve) => (release = () => resolve(htmlPage("build 2")))),
      () => new Promise(() => {}),
    ),
  });
  // The first visit has nothing kept: the network's page, kept for the next.
  const first = await fetchEvent(worker, "navigate");
  expect(await first!.text()).toBe("build 1");
  await worker.settled();
  expect(await worker.keptPage()).toBe("build 1");
  // The next visit doesn't wait for the network, which meanwhile has a new build.
  const second = await fetchEvent(worker, "navigate", undefined, "/");
  expect(await second!.text()).toBe("build 1");
  release!();
  await worker.settled();
  expect(await worker.keptPage()).toBe("build 2");
  // The load after shows the new build, without the network (which no longer answers).
  const third = await fetchEvent(worker, "navigate", undefined, "/h/srv");
  expect(await third!.text()).toBe("build 2");
});

test("Access sending the person to sign in drops the kept page, so the next load goes to the network", async () => {
  for (const refusal of [
    () => opaqueRedirect(),
    () => new Response(null, { status: 302, headers: { Location: "https://example.test/login" } }),
    () => new Response("no", { status: 401 }),
    () => new Response("no", { status: 403 }),
  ]) {
    const signIn = new Response(null, {
      status: 302,
      headers: { Location: "https://example.test/login" },
    });
    const worker = loadWorker({
      fetch: network(
        async () => htmlPage("build 1"),
        async () => refusal(),
        async () => signIn,
      ),
    });
    await fetchEvent(worker, "navigate");
    await worker.settled();
    // This load still gets the kept page at once (its early script reloads when its bootstrap read is redirected).
    expect(await (await fetchEvent(worker, "navigate"))!.text()).toBe("build 1");
    await worker.settled();
    expect(await worker.keptPage()).toBeUndefined();
    expect(await fetchEvent(worker, "navigate")).toBe(signIn);
  }
});

test("an unreachable host or no network keeps the kept page, and a page that isn't the shell is never kept", async () => {
  const worker = loadWorker({
    fetch: network(
      async () => htmlPage("build 1"),
      async () => new Response("tunnel error", { status: 530 }),
      () => Promise.reject(new TypeError("offline")),
      async () => new Response("boom", { status: 500 }),
      async () => new Response("plain", { status: 200, headers: { "Content-Type": "text/plain" } }),
    ),
  });
  await fetchEvent(worker, "navigate");
  for (let visit = 0; visit < 4; visit++) {
    expect(await (await fetchEvent(worker, "navigate"))!.text()).toBe("build 1");
    await worker.settled();
    expect(await worker.keptPage()).toBe("build 1");
  }
});

test("only app routes come from the kept page: Access's sign-out, the API and files go to the network", async () => {
  const marker = new Response("from the network");
  const worker = loadWorker({
    fetch: network(
      async () => htmlPage("build 1"),
      async () => marker,
    ),
  });
  await fetchEvent(worker, "navigate");
  await worker.settled();
  for (const path of [
    "/cdn-cgi/access/logout",
    "/trustme/bootstrap.json",
    "/api/session",
    "/ws/e2ee",
    "/index.html",
    "/icons/192.png",
  ])
    expect([path, await fetchEvent(worker, "navigate", undefined, path)]).toEqual([path, marker]);
  await worker.settled();
  expect(await worker.keptPage()).toBe("build 1");
});

test("a navigation gets the network's answer, a redirect to sign in included, or the preloaded one", async () => {
  const page = new Response("<title>Trustme</title>", { status: 200 });
  const signIn = new Response(null, {
    status: 302,
    headers: { Location: "https://example.test/login" },
  });
  for (const answer of [page, signIn]) {
    const worker = loadWorker({ fetch: () => Promise.resolve(answer) });
    expect(await fetchEvent(worker, "navigate")).toBe(answer);
  }
  const preloaded = new Response("preloaded");
  const worker = loadWorker({ fetch: () => Promise.reject(new Error("not asked")) });
  expect(await fetchEvent(worker, "navigate", Promise.resolve(preloaded))).toBe(preloaded);
});

test("a navigation with no answer, or the tunnel's gateway error, shows that Trustme can't be reached", async () => {
  const offline = loadWorker();
  const shown = (await fetchEvent(offline, "navigate"))!;
  for (const status of [502, 503, 504, 530]) {
    const worker = loadWorker({
      fetch: () => Promise.resolve(new Response("tunnel error", { status })),
    });
    const page = (await fetchEvent(worker, "navigate"))!;
    expect(await page.text()).toContain("Can't reach Trustme");
  }
  expect(shown.status).toBe(503);
  expect(shown.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(shown.headers.get("cache-control")).toBe("no-store");
  expect(shown.headers.get("content-security-policy")).toBe(
    "default-src 'none'; style-src 'unsafe-inline'",
  );
  const html = await shown.text();
  expect(html).toContain("Can't reach Trustme");
  expect(html).toContain('<a href="">Try again</a>');
  expect(html).toContain("background:#1b1c1e");
  expect(html).not.toMatch(/hoorse|<script/i);
  // A server error that isn't the gateway's is the app's to show.
  const failing = new Response("boom", { status: 500 });
  const worker = loadWorker({ fetch: () => Promise.resolve(failing) });
  expect(await fetchEvent(worker, "navigate")).toBe(failing);
});

test("push bounds the payload, keeps only routing data and shows the Trustme icons", async () => {
  const worker = loadWorker();
  const push = worker.listeners.get("push");
  expect(push).toBeDefined();
  const { event, waits } = pushEvent({
    json: () => ({
      title: "T".repeat(500),
      body: "B".repeat(5000),
      data: { serverId: "host-1", sessionID: "ses_1", extra: "not passed through" },
    }),
  });
  push!(event);
  await Promise.all(waits);
  expect(worker.shown).toHaveLength(1);
  expect(worker.shown[0].title).toHaveLength(200);
  expect(worker.shown[0].options.body).toHaveLength(2000);
  expect(worker.shown[0].options).toMatchObject({
    icon: ICON_512,
    badge: ICON_192,
    tag: "session:ses_1",
    data: { serverId: "host-1", sessionID: "ses_1" },
  });
  expect(worker.shown[0].options.data).not.toHaveProperty("extra");
});

test("push falls back to Trustme defaults for no data or a non-JSON body", async () => {
  const worker = loadWorker();
  const push = worker.listeners.get("push")!;
  const empty = pushEvent();
  push(empty.event);
  await Promise.all(empty.waits);
  expect(worker.shown[0]).toEqual({
    title: "Trustme",
    options: { body: "New activity in Trustme.", data: {}, icon: ICON_512, badge: ICON_192 },
  });

  const plain = pushEvent({
    json: () => {
      throw new Error("not JSON");
    },
    text: () => "P".repeat(3000),
  });
  push(plain.event);
  await Promise.all(plain.waits);
  expect(worker.shown[1].title).toBe("Trustme");
  expect(worker.shown[1].options.body).toHaveLength(2000);
  expect(worker.shown[1].options.tag).toBeUndefined();
});

test("notification click focuses the app window and opens the session route", async () => {
  const calls: string[] = [];
  const client: ClientRecord = {
    url: ORIGIN + "/",
    async focus() {
      calls.push("focus");
    },
    async navigate(url) {
      calls.push("navigate " + url);
    },
    postMessage() {
      calls.push("postMessage");
    },
  };
  const worker = loadWorker({ clients: [client] });
  let closed = false;
  const click = clickEvent({
    close: () => {
      closed = true;
    },
    data: { serverId: "host 1", sessionID: "ses/1" },
  });
  worker.listeners.get("notificationclick")!(click.event);
  await Promise.all(click.waits);
  expect(closed).toBe(true);
  const target = ORIGIN + "/h/host%201/s/ses%2F1";
  expect(calls).toEqual(["focus", "navigate " + target]);
  expect(worker.opened).toEqual([]);
});

test("notification click falls back to a message or a new window when navigate is unavailable", async () => {
  const messages: Array<{ message: unknown; origin: string | undefined }> = [];
  const client: ClientRecord = {
    url: ORIGIN + "/",
    async focus() {},
    postMessage(message, targetOrigin) {
      messages.push({ message, origin: targetOrigin });
    },
  };
  const worker = loadWorker({ clients: [client] });
  const click = clickEvent({ close() {}, data: { serverId: "h1", sessionID: "s1" } });
  worker.listeners.get("notificationclick")!(click.event);
  await Promise.all(click.waits);
  expect(messages).toEqual([
    { message: { type: "trustme:open", url: ORIGIN + "/h/h1/s/s1" }, origin: ORIGIN },
  ]);

  const opener = loadWorker();
  const openClick = clickEvent({ close() {}, data: {} });
  opener.listeners.get("notificationclick")!(openClick.event);
  await Promise.all(openClick.waits);
  expect(opener.opened).toEqual([ORIGIN + "/"]);
});

/** Runs static/trustme-theme.js against a page whose localStorage holds `stored`; returns what it changed. */
function paintBeforeApp(stored: Record<string, string>) {
  const keys = Object.keys(stored);
  const styles: string[] = [];
  const metas: Record<
    string,
    { content: string; setAttribute(name: string, value: string): void }
  > = {};
  const meta = (name: string, content: string) =>
    (metas[name] = {
      content,
      setAttribute: (_attribute, value) => void (metas[name].content = value),
    });
  meta("color-scheme", "dark");
  meta("theme-color", "#1b1c1e");
  const localStorage = {
    length: keys.length,
    key: (index: number) => keys[index] ?? null,
    getItem: (key: string) => stored[key] ?? null,
  };
  const document = {
    createElement: () => ({ textContent: "" }),
    head: { appendChild: (element: { textContent: string }) => styles.push(element.textContent) },
    querySelector: (selector: string) =>
      metas[/meta\[name="([^"]+)"\]/.exec(selector)?.[1] ?? ""] ?? null,
  };
  const script = readFileSync(new URL("./static/trustme-theme.js", import.meta.url), "utf8");
  compileFunction(script, ["localStorage", "document"])(localStorage, document);
  return { styles, scheme: metas["color-scheme"].content, bars: metas["theme-color"].content };
}

test("the theme script paints the page light before the app only for Trustme Light", () => {
  const settings = (theme: string): Record<string, string> => ({
    "nsh:com.ragokan.trustme.nsh/other": "{}",
    "nsh:com.ragokan.trustme.nsh/@hoorse:app-settings": JSON.stringify({
      theme,
      uiFont: "default",
    }),
  });
  const light = paintBeforeApp(settings("trustmeLight"));
  expect(light.styles).toEqual([
    "html, body { background: #fbfaf8 !important; color: #1b1c1e !important; }",
  ]);
  expect(light.scheme).toBe("light");
  // The browser's bars follow the page: Trustme Light's background, not the dark one the page starts with.
  expect(light.bars).toBe("#fbfaf8");
  const others: Record<string, string>[] = [
    settings("trustme"),
    {},
    { "x/@hoorse:app-settings": "not json" },
  ];
  for (const stored of others)
    expect(paintBeforeApp(stored)).toEqual({ styles: [], scheme: "dark", bars: "#1b1c1e" });
});

/** Runs static/trustme-early.js with the bootstrap read answering `response`; returns what it did. */
async function earlyRead(
  response: Response | OpaqueRedirect,
  session: Record<string, string> = {},
) {
  const calls: string[] = [];
  const window: { __trustmeBootstrap?: Promise<Response | OpaqueRedirect> } = {};
  const sessionStorage = {
    getItem: (key: string) => session[key] ?? null,
    setItem: (key: string, value: string) => void (session[key] = value),
  };
  const caches = { delete: async (name: string) => void calls.push("drop " + name) };
  const location = { reload: () => void calls.push("reload") };
  const fetchStub = async (url: string, init: { redirect?: string }) => {
    calls.push(`read ${url} ${init.redirect}`);
    return response;
  };
  const script = readFileSync(new URL("./static/trustme-early.js", import.meta.url), "utf8");
  compileFunction(script, ["window", "fetch", "sessionStorage", "caches", "location"])(
    window,
    fetchStub,
    sessionStorage,
    caches,
    location,
  );
  const taken = await Promise.race([
    window.__trustmeBootstrap!,
    Bun.sleep(50).then(() => "pending" as const),
  ]);
  return { calls, taken, session };
}

test("the early script reloads without the kept page when Access redirects its bootstrap read, once a minute at most", async () => {
  const redirected = opaqueRedirect();
  const first = await earlyRead(redirected);
  expect(first.calls).toEqual([
    `read /trustme/bootstrap.json manual`,
    `drop ${PAGE_CACHE}`,
    "reload",
  ]);
  // The app never takes the read, so it never starts on what the device kept.
  expect(first.taken).toBe("pending");
  // Redirected again within the minute: no second reload; the app sees the refusal.
  const again = await earlyRead(redirected, first.session);
  expect(again.calls).toEqual([`read /trustme/bootstrap.json manual`]);
  expect(again.taken).toBe(redirected);
  // A bootstrap is handed to the app as it came.
  const ok = new Response("{}", { status: 200 });
  const read = await earlyRead(ok);
  expect(read.calls).toEqual([`read /trustme/bootstrap.json manual`]);
  expect(read.taken).toBe(ok);
});
