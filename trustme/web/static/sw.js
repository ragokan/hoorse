// Trustme's web service worker (built into /sw.js by trustme/web/build.mjs).
//
// Its jobs are Web Push (show the daemon's bounded, already-redacted notification payload and open
// the session a tap names, /h/<serverId>/s/<sessionID>), the page from the device on a return visit,
// and a page saying Trustme can't be reached when a navigation gets no answer and none is kept.
//
// The page (index.html, the same for every app route) is kept in one Cache Storage entry. A navigation
// to an app route gets the kept page at once, without waiting for the tunnel, and the network's answer
// (navigation preload) replaces it in the background, so a deploy shows on the next load. A redirect or
// refusal (Access sending a signed-out person to sign in) drops it, so the next load goes to the network;
// the page's early script reloads at once when its bootstrap read is redirected (trustme-early.js).
// Hashed files are immutable in the HTTP cache, so the page is all it keeps. Only navigations pass
// through it; everything else, the API included, goes straight to the network.
const ICON_192 = "__ICON_192__";
const ICON_512 = "__ICON_512__";
const COLORS = { background: "__BACKGROUND__", foreground: "__FOREGROUND__", accent: "__ACCENT__" };
// Cloudflare's answers when the host or its tunnel is down (530: the tunnel has no connection).
const UNREACHABLE = new Set([502, 503, 504, 530]);
// The kept page: bump the name when what is kept changes shape. trustme-early.js names it too.
const PAGE_CACHE = "trustme-page-v1";
const PAGE_KEY = "/";
// Routes the daemon or Cloudflare answer with something other than the page: Access's own (sign-out), the API and the
// socket. Paths with an extension are files.
const NOT_THE_PAGE = /^\/(cdn-cgi|trustme|api|ws)(\/|$)/;
// The daemon's payload is already bounded and redacted; the worker bounds it again before it reaches
// the browser's notification UI.
const LIMITS = { title: 200, body: 2000, field: 256 };

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      // The page's request starts with the worker's, so the network's answer costs no start-up time.
      await self.registration.navigationPreload?.enable();
      for (const name of await caches.keys())
        if (name.startsWith("trustme-page-") && name !== PAGE_CACHE) await caches.delete(name);
      await self.clients.claim();
    })(),
  ),
);

function unreachablePage() {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark"><title>Trustme</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:${COLORS.background};color:${COLORS.foreground};font:16px/1.5 -apple-system,system-ui,sans-serif;text-align:center}main{padding:24px;max-width:360px}h1{font-size:20px;font-weight:600;margin:0 0 8px}p{margin:0 0 24px;opacity:.8}a{display:inline-block;padding:10px 20px;border-radius:8px;background:${COLORS.accent};color:#fff;text-decoration:none}</style></head><body><main><h1>Can't reach Trustme</h1><p>Check your internet connection. If it works, the Mac Trustme runs on may be asleep or off.</p><a href="">Try again</a></main></body></html>`;
  return new Response(html, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}

function isAppRoute(url) {
  const path = new URL(url).pathname;
  return !NOT_THE_PAGE.test(path) && !/\.[^/]*$/.test(path);
}

/** The network's answer for the page: an Access redirect (opaque) and every other answer go to the page as they are. */
async function fromNetwork(network) {
  try {
    const response = await network;
    return UNREACHABLE.has(response.status) ? unreachablePage() : response;
  } catch {
    return unreachablePage();
  }
}

/** Keeps the network's page for the next load, or drops the kept one when Access refused or redirected. */
async function keep(copy) {
  const kept = await caches.open(PAGE_CACHE);
  const type = copy.headers.get("content-type") || "";
  if (
    copy.status === 200 &&
    copy.type !== "opaqueredirect" &&
    !copy.redirected &&
    type.startsWith("text/html")
  )
    await kept.put(PAGE_KEY, copy);
  else if (
    copy.type === "opaqueredirect" ||
    (copy.status >= 300 && copy.status < 400) ||
    copy.status === 401 ||
    copy.status === 403
  )
    await kept.delete(PAGE_KEY);
}

self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  const network = (async () => (await event.preloadResponse) || (await fetch(event.request)))();
  if (typeof caches === "undefined" || !isAppRoute(event.request.url)) {
    event.respondWith(fromNetwork(network));
    return;
  }
  // Copied before the page reads the body; a failed or unreachable answer keeps what is kept.
  const kept = network.then((response) => keep(response.clone())).catch(() => {});
  event.waitUntil(kept);
  event.respondWith(
    (async () => {
      const page = await caches
        .open(PAGE_CACHE)
        .then((cache) => cache.match(PAGE_KEY))
        // No Cache Storage to read (a cleared or over-quota origin): the network answers, as on a first visit.
        .catch(() => undefined);
      return page || fromNetwork(network);
    })(),
  );
});

function bounded(value, max) {
  return value.length > max ? value.slice(0, max) : value;
}

function readData(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const data = {};
  for (const key of ["serverId", "sessionID"]) {
    const raw = typeof value[key] === "string" ? value[key].trim() : "";
    if (raw) data[key] = bounded(raw, LIMITS.field);
  }
  return data;
}

function readPayload(event) {
  const fallback = { title: "Trustme", body: "New activity in Trustme.", data: {} };
  if (!event.data) return fallback;
  try {
    const parsed = event.data.json();
    if (!parsed || typeof parsed !== "object") return fallback;
    const title = typeof parsed.title === "string" && parsed.title ? parsed.title : fallback.title;
    const body = typeof parsed.body === "string" ? parsed.body : fallback.body;
    return {
      title: bounded(title, LIMITS.title),
      body: bounded(body, LIMITS.body),
      data: readData(parsed.data),
    };
  } catch {
    try {
      return { ...fallback, body: bounded(event.data.text() || fallback.body, LIMITS.body) };
    } catch {
      return fallback;
    }
  }
}

function sessionPath(data) {
  const serverId = typeof data.serverId === "string" ? data.serverId.trim() : "";
  const sessionID = typeof data.sessionID === "string" ? data.sessionID.trim() : "";
  if (!serverId || !sessionID) return "/";
  return `/h/${encodeURIComponent(serverId)}/s/${encodeURIComponent(sessionID)}`;
}

self.addEventListener("push", (event) => {
  const payload = readPayload(event);
  const data = payload.data;
  const options = {
    body: payload.body,
    data,
    icon: ICON_512,
    badge: ICON_192,
  };
  if (data.sessionID) options.tag = `session:${data.sessionID}`;
  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = readData(event.notification.data);
  const target = new URL(sessionPath(data), self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        await client.focus();
        if ("navigate" in client) {
          try {
            await client.navigate(target);
            return;
          } catch {
            // Fall through to a message the page can handle, or a new window.
          }
        }
        if (client.url !== target) {
          client.postMessage({ type: "trustme:open", url: target }, self.location.origin);
        }
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});
