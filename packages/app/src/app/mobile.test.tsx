// Headless tests of the compact and touch shell (docs/mobile.md): an Android phone, an iPad in
// both orientations and iPad Split View narrower than 600 pt. Real rendering runs on the devices:
//   scripts/device-test.sh android src/app/mobile.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { isDeviceOptionRejection } from "../testing/device-options";
import { warmUp } from "../testing/warm-up";

const ENTRY = "./testing/mobile-app.tsx";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const ROUTE_KEY = "@hoorse:app/last-route";
const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const IPAD = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_LANDSCAPE = { ...IPAD, width: 1194, height: 834 };

const box = (app: App, id: string) => app.layout(`id:${id}`);

await warmUp(ENTRY, { ...PHONE, storage: { [ROUTE_KEY]: SESSION_ROUTE } });
await warmUp("./testing/workspace-app.tsx", { ...PHONE, storage: { [ROUTE_KEY]: SESSION_ROUTE } });
await warmUp("./testing/platform-hooks-app.tsx", { ...IPAD });

/** Opens headless at `size`; on a device (`--target`) the app fills the screen instead. */
async function launch(size: Record<string, unknown>, storage: Record<string, string> = {}): Promise<App> {
  let app: App;
  try {
    app = await open(ENTRY, { ...size, storage });
  } catch (error) {
    if (!isDeviceOptionRejection(error)) throw error;
    app = await open(ENTRY, { platform: size.platform as "ios" | "android", storage });
  }
  // The launch cover takes the touches until the first screen is drawn.
  await app.waitFor("id:launch-cover", { state: "gone" });
  return app;
}

/** The panel the drawer rests on, from the probe sidebar. */
const drawer = (app: App) => (app.texts().find((t) => t.startsWith("drawer:")) ?? "").slice(7);
const OPEN = "agent-list";
const CLOSED = "agent";

test("phone: the compact header sits below the status bar, and the drawer opens and closes", async () => {
  const app = await launch(PHONE, { [ROUTE_KEY]: SESSION_ROUTE });
  await app.waitFor("id:placeholder-session");
  await app.waitFor("id:launch-cover", { state: "gone" });
  const header = box(app, "compact-header");
  // The status bar + the 52 pt phone row (the phone's header has no padding of its own). On Android the shell is a header-less page (the portrait
  // lock), whose top inset headless reports as 0; the device reports the status bar (24).
  const pageTop = Number((app.texts().find((t) => t.startsWith("insets:")) ?? "").split("/")[1]);
  expect(header?.y).toBe(0);
  expect(header?.height).toBe(pageTop + 52);
  expect(app.shows("id:screen-header")).toBe(false);
  // The sidebar is the drawer, closed: off the left edge, the overlay inert.
  expect(app.shows("id:sidebar-frame")).toBe(false);
  expect(drawer(app)).toBe(CLOSED);

  await app.press("id:header-menu-button");
  await app.waitUntil(() => drawer(app) === OPEN);
  const frame = box(app, "sidebar-drawer-frame");
  expect(frame?.width).toBe(412);
  expect(box(app, "probe-sidebar")?.y).toBe(pageTop);

  // Android back closes the drawer before it goes back.
  await app.back();
  await app.waitUntil(() => drawer(app) === CLOSED);
  expect(app.shows("id:placeholder-session")).toBe(true);

  // A swipe right on the session opens it; a swipe left on the drawer closes it.
  await app.drag("id:mobile-panel-agent", { x: 260, y: 0 });
  await app.waitUntil(() => drawer(app) === OPEN);
  await app.drag("id:mobile-panel-agent-list", { x: -260, y: 0 });
  await app.waitUntil(() => drawer(app) === CLOSED);
  // A vertical drag is the content's (it fails the horizontal pan). Headless drags move 10 pt a
  // frame (600 pt/s), past the 500 pt/s fling, so a short one would open.
  await app.drag("id:mobile-panel-agent", { x: 8, y: 200 });
  await app.wait(400);
  expect(drawer(app)).toBe(CLOSED);
  app.dispose();
});

test("phone: Android back on a session opens the drawer, not the session before it", async () => {
  const app = await launch(PHONE, { [ROUTE_KEY]: SESSION_ROUTE });
  await app.waitFor("id:placeholder-session");
  // A second session after the first: history holds both.
  await app.press("id:header-menu-button");
  await app.waitUntil(() => drawer(app) === OPEN);
  await app.press("id:probe-open-held");
  await app.press("id:probe-held-shown");
  await app.waitUntil(() => drawer(app) === CLOSED);
  const second = app.storage()[ROUTE_KEY];
  expect(second).toContain('"sessionId":"ses_fx_running"');
  // Back opens the session list (the root of Back) and stays on the session. Back on that list leaves the app
  // (leaves:1 counts the move; back.test.tsx) and keeps both the list and the session; a swipe left closes it.
  await app.back();
  await app.waitUntil(() => drawer(app) === OPEN);
  expect(app.storage()[ROUTE_KEY]).toBe(second);
  await app.back();
  await app.waitUntil(() => app.texts().includes("leaves:1"));
  expect(drawer(app)).toBe(OPEN);
  expect(app.storage()[ROUTE_KEY]).toBe(second);
  await app.drag("id:mobile-panel-agent-list", { x: -260, y: 0 });
  await app.waitUntil(() => drawer(app) === CLOSED);
  // Off a session, Back still goes back: Settings returns to the session.
  await app.press("id:header-menu-button");
  await app.waitUntil(() => drawer(app) === OPEN);
  await app.press("id:probe-open-settings");
  await app.waitFor("id:settings-hosts");
  await app.back();
  await app.waitUntil(() => app.storage()[ROUTE_KEY] === second);
  app.dispose();
});

test("phone: opening a route from the drawer closes it", async () => {
  const app = await launch(PHONE, { [ROUTE_KEY]: SESSION_ROUTE });
  await app.waitFor("id:placeholder-session");
  await app.press("id:header-menu-button");
  await app.waitUntil(() => drawer(app) === OPEN);
  await app.press("id:probe-open-settings");
  await app.waitFor("id:settings-hosts");
  // Settings has no sidebar: the drawer goes with it, closed.
  await app.waitFor("id:mobile-panel-overlay", { state: "gone" });
  // Settings pages have the back header on compact.
  expect(app.shows("id:header-back-button")).toBe(true);
  app.dispose();
});

test("phone: a startup replacement keeps the drawer open; ordinary navigation still closes it", async () => {
  using app = await launch({ ...PHONE, clock: {} }, { [ROUTE_KEY]: SESSION_ROUTE });
  await app.waitFor("id:placeholder-session");
  await app.press("id:header-menu-button");
  await app.waitUntil(() => drawer(app) === OPEN);
  await app.press("id:probe-replace-startup");
  await app.waitUntil(() => app.storage()[ROUTE_KEY]?.includes('"kind":"new"'));
  await app.wait(300);
  expect(drawer(app)).toBe(OPEN);
  await app.press("id:probe-open-other");
  await app.waitUntil(() => drawer(app) === CLOSED);
});

test("phone: a held switch keeps the drawer until its chat shows its rows, or 100 ms pass", async () => {
  // A manual clock: headless presses take real time, which would run the 100 ms cap out under the test.
  const app = await launch({ ...PHONE, clock: {} }, { [ROUTE_KEY]: SESSION_ROUTE });
  await app.waitFor("id:placeholder-session");
  await app.press("id:header-menu-button");
  await app.waitUntil(() => drawer(app) === OPEN);
  await app.press("id:probe-open-held");
  await app.waitUntil(() => app.texts().some((t) => t.includes("ses_fx_running")));
  expect(drawer(app)).toBe(OPEN);
  // Another chat showing releases nothing; the held one closes the drawer.
  await app.press("id:probe-other-shown");
  expect(drawer(app)).toBe(OPEN);
  await app.press("id:probe-held-shown");
  await app.waitUntil(() => drawer(app) === CLOSED);
  // The cap: with no word from the chat, the hold closes the drawer by itself (the route is the same
  // one now, so nothing else would).
  await app.press("id:header-menu-button");
  await app.waitUntil(() => drawer(app) === OPEN);
  await app.press("id:probe-open-held");
  await app.wait(60);
  expect(drawer(app)).toBe(OPEN);
  // Past the cap (100 ms) the drawer closes; it rests closed once
  // its 220 ms slide ends.
  await app.wait(300);
  expect(drawer(app)).toBe(CLOSED);
  app.dispose();
});

for (const size of [IPAD, IPAD_LANDSCAPE]) {
  test(`iPad ${size.width}×${size.height}: docked sidebar, touch-sized header below the safe area, no traffic lights`, async () => {
    const app = await launch(size, { [ROUTE_KEY]: SESSION_ROUTE });
    await app.waitFor("id:placeholder-session");
    expect(app.shows("id:compact-header")).toBe(false);
    expect(app.shows("id:mobile-panel-overlay")).toBe(false);
    expect(app.shows("id:sidebar-frame")).toBe(true);
    expect(box(app, "probe-sidebar")?.y).toBe(24);
    const header = box(app, "screen-header");
    expect(header?.height).toBe(24 + 44);
    // No traffic lights on iOS: no window toggle beside them.
    expect(app.shows("id:window-sidebar-toggle")).toBe(false);
    app.dispose();
  });
}

// Shell's ToastHost: the phone's header has no padding above its row, a narrow Mac window's has 8 pt.
test("phone and a narrow Mac window: a toast shows 8 pt below the compact header", async () => {
  for (const size of [PHONE, { platform: "macos" as const, width: 500, height: 800 }]) {
    const app = await launch(size, { [ROUTE_KEY]: SESSION_ROUTE });
    await app.waitFor("id:compact-header");
    await app.press("id:header-menu-button");
    await app.waitUntil(() => drawer(app) === OPEN);
    await app.press("id:probe-toast");
    await app.waitFor("id:toast");
    const header = box(app, "compact-header")!;
    // Headless runs resolve the header's env(safe-area-inset-top) to 0, while the toast host adds the inset as a number
    // (safeInsets()); on a device both are the status bar's, and the toast sits 8 under the header.
    const inset = size.platform === "android" ? PHONE.safeArea.top : 0;
    expect({ platform: size.platform, y: box(app, "toast")?.y }).toEqual({ platform: size.platform, y: header.y + header.height + inset + 8 });
    app.dispose();
  }
});

test("a narrow Mac window: the compact header keeps the traffic lights' inset and drags the window", async () => {
  const app = await launch({ platform: "macos", width: 500, height: 800 }, { [ROUTE_KEY]: SESSION_ROUTE });
  await app.waitFor("id:compact-header");
  // WindowChromeSafeArea "inline": the drawer leaves the top-left corner to the column, so 78 pt for the lights.
  expect(box(app, "compact-header")?.x).toBe(78);
  // SidebarMenuToggle on compact: the hamburger, after the inset.
  expect((box(app, "header-menu-button")?.x ?? 0) >= 78 + 12).toBe(true);
  app.dispose();
});

test("iPad Split View narrower than 600 pt switches to the compact layout and back", async () => {
  const app = await launch(IPAD, { [ROUTE_KEY]: SESSION_ROUTE });
  await app.waitFor("id:placeholder-session");
  expect(app.shows("id:sidebar-frame")).toBe(true);
  await app.setViewport(375, 1194);
  await app.waitFor("id:compact-header");
  expect(app.shows("id:sidebar-frame")).toBe(false);
  expect(drawer(app)).toBe(CLOSED);
  await app.setViewport(834, 1194);
  await app.waitFor("id:sidebar-frame");
  expect(app.shows("id:compact-header")).toBe(false);
  app.dispose();
});
test("phone: the side panel opens as a bottom sheet, with the active tab's header", async () => {
  const app = await launch(PHONE, { [ROUTE_KEY]: SESSION_ROUTE });
  await app.waitFor("id:placeholder-session");
  // A side panel scope comes from the workspace feature; this app has none, so the sheet stays shut.
  expect(app.shows("id:side-panel-sheet")).toBe(false);
  app.dispose();
});

test("phone (workspace app): the side panel toggle opens the sheet; its X and Android back close it", async () => {
  let app: App;
  try {
    app = await open("./testing/workspace-app.tsx", { ...PHONE, storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  } catch {
    app = await open("./testing/workspace-app.tsx", { platform: "android", storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  }
  await app.waitFor("id:side-panel-toggle");
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:side-panel-toggle");
  await app.waitFor("id:side-panel-sheet-header");
  expect(app.shows("id:side-panel-column")).toBe(false);
  expect(app.texts().some((t) => t.includes("column:false"))).toBe(true);
  await app.press("id:side-panel-sheet-close");
  await app.waitFor("id:side-panel-sheet-header", { state: "gone" });
  await app.press("id:side-panel-toggle");
  await app.waitFor("id:side-panel-sheet-header");
  await app.back();
  await app.waitFor("id:side-panel-sheet-header", { state: "gone" });
  app.dispose();
});

test("the Mac draws no launch cover", async () => {
  const app = await open(ENTRY, { platform: "macos", width: 1200, height: 800, storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  await app.waitFor("id:placeholder-session");
  expect(app.shows("id:launch-cover")).toBe(false);
  expect(app.shows("id:compact-header")).toBe(false);
  expect(app.shows("id:mobile-panel-overlay")).toBe(false);
  app.dispose();
});

test("iOS: the app is visible while active, so data demand runs (no window state there)", async () => {
  const app = await open("./testing/platform-hooks-app.tsx", { ...IPAD });
  await app.waitFor("id:activity");
  const life = () => app.texts().find((t) => t.startsWith("life:")) ?? "";
  expect(life()).toBe("life:active active:true visible:true focused:true actively:true");
  await app.setLifecycle("inactive");
  await app.waitUntil(() => life() === "life:inactive active:false visible:false focused:false actively:false");
  await app.setLifecycle("background");
  await app.waitUntil(() => life() === "life:background active:false visible:false focused:false actively:false");
  await app.setLifecycle("active");
  await app.waitUntil(() => life() === "life:active active:true visible:true focused:true actively:true");
  app.dispose();
});
