// What app/offline*.test.tsx share: the windows, an online run that leaves the cache, and the session list.
import { type App, open } from "nsh/test";
import { HOST_ID } from "./offline-app";

export const ENTRY = "./testing/offline-app.tsx";
export const DESKTOP = { platform: "macos" as const, width: 1200, height: 800 };
export const PHONE = { platform: "android" as const, width: 390, height: 844 };
export const ROUTE_KEY = "@hoorse:app/last-route";
export const CHAT = JSON.stringify({ kind: "session", hostId: HOST_ID, sessionId: "ses_fx_idle" });
export const cacheKeys = (app: App) => Object.keys(app.storage()).filter((key) => key.startsWith("opencode-"));

/** An online run that opens the chat and lets the cache settle; returns the Storage it left. */
export async function warm(window: typeof DESKTOP | typeof PHONE, storage: Record<string, string> = {}) {
  const app = await open(ENTRY, { ...window, storage: { [ROUTE_KEY]: CHAT, ...storage } });
  await app.waitFor("id:user-message", { timeout: 20_000 });
  await app.waitUntil(() => cacheKeys(app).some((key) => key.includes(":tail:")) && cacheKeys(app).some((key) => key.includes("replica")));
  await app.wait(1200);
  const saved = app.storage();
  app.dispose();
  return saved;
}

/** The session list: docked on the desktop, a drawer a person opens on the phone (`inside` names a view in it). */
export async function openList(app: App, window: typeof DESKTOP | typeof PHONE, inside = "id:sidebar-history") {
  if (window !== PHONE) return;
  await app.waitFor("id:launch-cover", { state: "gone" });
  // A swipe: the fixture's hidden network buttons lie over the menu button.
  await app.drag("id:mobile-panel-agent", { x: 260, y: 0 });
  await app.waitFor(inside);
  // The drawer's slide: rows still left of the window are not on screen yet.
  await app.wait(300);
}

export const NOTE = /^Offline · last updated /;
