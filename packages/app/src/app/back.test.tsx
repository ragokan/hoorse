// Android Back in the compact shell (src/app/layout/MobilePanels.tsx, the catch-all in src/app/root.tsx): the session
// list Back opens from a chat is the root of Back, and a press nothing else consumes leaves the app through leaveApp
// (Default's d779d7600c, back-handler.android.ts). Headless runs link no native task module, so the fixture stands in
// for it and counts the moves (`leaves:N`).
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./testing/mobile-app.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const SESSION = { kind: "session", hostId: "local", sessionId: "ses_fx_idle" };
const OPEN = "agent-list";
const CLOSED = "agent";

async function launch(route: unknown): Promise<App> {
  const app = await open(ENTRY, { ...PHONE, storage: { [ROUTE_KEY]: JSON.stringify(route) } });
  await app.waitFor("id:launch-cover", { state: "gone" });
  return app;
}

const drawer = (app: App) => (app.texts().find((t) => t.startsWith("drawer:")) ?? "").slice(7);
const counted = (app: App, prefix: string) => Number((app.texts().find((t) => t.startsWith(prefix)) ?? prefix + "0").slice(prefix.length));
const leaves = (app: App) => counted(app, "leaves:");
const presses = (app: App) => counted(app, "presses:");

/** Opens the drawer from a session and presses the probe row that switches to a session. */
async function switchFromDrawer(app: App, probe: string): Promise<void> {
  await app.press("id:header-menu-button");
  await app.waitUntil(() => drawer(app) === OPEN);
  await app.press(probe);
}

test("chat, then the root list, then leave: the next Back leaves once, and the list and the route stay", async () => {
  const app = await launch(SESSION);
  await app.waitFor("id:placeholder-session");
  await app.back();
  await app.waitUntil(() => drawer(app) === OPEN);
  const route = app.storage()["@hoorse:app/last-route"];
  await app.back();
  await app.waitUntil(() => leaves(app) === 1);
  await app.wait(100);
  expect(leaves(app)).toBe(1);
  expect(drawer(app)).toBe(OPEN);
  expect(app.storage()[ROUTE_KEY]).toBe(route);
  expect(app.shows("id:placeholder-session")).toBe(true);
  app.dispose();
});

test("a list the user opened takes three Backs from a chat: it closes, the root list opens, the app leaves", async () => {
  const app = await launch(SESSION);
  await app.waitFor("id:placeholder-session");
  await app.press("id:header-menu-button");
  await app.waitUntil(() => drawer(app) === OPEN);
  await app.back();
  await app.waitUntil(() => drawer(app) === CLOSED);
  await app.back();
  await app.waitUntil(() => drawer(app) === OPEN);
  await app.back();
  await app.waitUntil(() => leaves(app) === 1);
  expect(drawer(app)).toBe(OPEN);
  app.dispose();
});

test("a list reopened after Back opened one is an overlay again: Back closes it, and the app stays", async () => {
  const app = await launch(SESSION);
  await app.waitFor("id:placeholder-session");
  await app.back();
  await app.waitUntil(() => drawer(app) === OPEN);
  // A swipe left closes the list (the open drawer covers the menu button); the menu button reopens it.
  await app.drag("id:mobile-panel-agent-list", { x: -260, y: 0 });
  await app.waitUntil(() => drawer(app) === CLOSED);
  await app.press("id:header-menu-button");
  await app.waitUntil(() => drawer(app) === OPEN);
  await app.back();
  await app.waitUntil(() => drawer(app) === CLOSED);
  await app.wait(100);
  expect(leaves(app)).toBe(0);
  app.dispose();
});

test("a newer Back listener takes Back from the root list; the app leaves once that listener is gone", async () => {
  const app = await launch(SESSION);
  await app.waitFor("id:placeholder-session");
  await app.back();
  await app.waitUntil(() => drawer(app) === OPEN);
  await app.press("id:probe-add-listener");
  await app.back();
  await app.waitUntil(() => presses(app) === 1);
  expect(drawer(app)).toBe(OPEN);
  expect(leaves(app)).toBe(0);
  await app.press("id:probe-remove-listener");
  await app.back();
  await app.waitUntil(() => leaves(app) === 1);
  app.dispose();
});

test("after several sidebar switches, one Back from the root list leaves; the route history is not stepped", async () => {
  const app = await launch(SESSION);
  await app.waitFor("id:placeholder-session");
  // Idle, then running (held until its chat shows), then done, then running again.
  await switchFromDrawer(app, "id:probe-open-held");
  await app.press("id:probe-held-shown");
  await app.waitUntil(() => drawer(app) === CLOSED);
  await switchFromDrawer(app, "id:probe-open-other");
  await app.waitUntil(() => drawer(app) === CLOSED);
  await switchFromDrawer(app, "id:probe-open-held");
  await app.press("id:probe-held-shown");
  await app.waitUntil(() => drawer(app) === CLOSED);
  const route = app.storage()[ROUTE_KEY];
  expect(route).toContain('"sessionId":"ses_fx_running"');
  await app.back();
  await app.waitUntil(() => drawer(app) === OPEN);
  await app.back();
  await app.waitUntil(() => leaves(app) === 1);
  expect(drawer(app)).toBe(OPEN);
  expect(app.storage()[ROUTE_KEY]).toBe(route);
  app.dispose();
});

test("Back closes the cold-start drawer, then leaves from the new-session composer", async () => {
  // No stored route: the app starts on New session, a non-session screen at the root of the route history.
  const app = await open(ENTRY, { ...PHONE, storage: {} });
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.waitUntil(() => drawer(app) === OPEN);
  await app.back();
  await app.waitUntil(() => drawer(app) === CLOSED);
  expect(leaves(app)).toBe(0);
  await app.back();
  await app.waitUntil(() => leaves(app) === 1);
  expect(app.texts().includes("New session")).toBe(true);
  app.dispose();
});
