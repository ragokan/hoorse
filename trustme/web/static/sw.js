// Trustme's web service worker (built into /sw.js by trustme/web/build.mjs).
//
// Its job is Web Push: show the daemon's bounded, already-redacted notification payload and open
// the session a tap names (/h/<serverId>/s/<sessionID>). It does not cache the shell: index.html
// is no-cache and hashed files are immutable, so the network is the source of truth.
const ICON_192 = "__ICON_192__";
const ICON_512 = "__ICON_512__";
// The daemon's payload is already bounded and redacted; the worker bounds it again before it reaches
// the browser's notification UI.
const LIMITS = { title: 200, body: 2000, field: 256 };

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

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
