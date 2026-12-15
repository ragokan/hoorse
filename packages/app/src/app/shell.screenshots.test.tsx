// The shell's geometry, checked by layout everywhere and saved as screenshots where something draws
// (headless runs draw nothing, so there only the layout checks run). In a headless Chrome, no window:
//   nsh test --target web src/app/shell.screenshots.test.tsx     → artifacts/app/*.png
// (`--target macos` draws in a real window on the screen: only when the owner asks.)
import { createShot, boxId as box, WINDOW } from "../testing/screenshot";
import { type App, expect, open, test } from "nsh/test";

const FIXTURE_APP = "./testing/fixture-app.tsx";
const WELCOME_APP = "./testing/welcome-app.tsx";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });

const shot = createShot(200, (name: string) => `artifacts/app/${name}.png`);

/**
 * The sidebar toggle, 28 pt: docked, at the right end of the sidebar's chrome row (303 − 12 − 28, centred in the
 * 43 pt above its border); closed, the window's beside the lights (78 + 12 − 8, 1 + (43 − 28) / 2). Headless
 * rounds the half point.
 */
function expectSidebarToggle(app: App, at: { x: number; y: number }) {
  // sidebar-menu-toggle.tsx: `aria-expanded` says whether the sidebar is open; HeaderToggleButton draws no highlight for it.
  expect(app.accessibility("id:menu-button")?.expanded).toBe(app.shows("id:sidebar"));
  expect(app.viewStyle("id:menu-button")?.backgroundColor ?? null).toBe(null);
  const toggle = box(app, "menu-button");
  expect(toggle?.x).toBe(at.x);
  expect(Math.abs((toggle?.y ?? 0) - at.y) <= 0.5).toBe(true);
  expect(toggle?.width).toBe(28);
  expect(toggle?.height).toBe(28);
}

test("shell geometry: docked, handle hover, resize, collapsed", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:placeholder-new");
  // Sidebar 304 (DEFAULT_SIDEBAR_WIDTH) with its right border: the panel is 303 and the border is the 1 pt
  // NSH's split handle takes at 303..304, so the header starts at 304. Its chrome row
  // is inside the border with the toggle at its right end; the header 44 tall.
  expect(box(app, "sidebar")).toEqual({ x: 0, y: 0, width: 303, height: 800 });
  expect(box(app, "sidebar-chrome-row")).toEqual({ x: 0, y: 0, width: 303, height: 44 });
  expectSidebarToggle(app, { x: 263, y: 7.5 });
  expect(app.shows("id:window-sidebar-toggle")).toBe(false);
  expect(box(app, "screen-header")).toEqual({ x: 304, y: 0, width: 896, height: 44 });
  await shot(app, "01-docked");

  await app.hover("label:Resize sidebar");
  await shot(app, "02-sidebar-handle-hover");
  await app.drag("label:Resize sidebar", { x: 80, y: 0 });
  await app.waitUntil(() => app.layout("id:sidebar")?.width === 383);
  expect(box(app, "screen-header")).toEqual({ x: 384, y: 0, width: 816, height: 44 });

  await app.press("label:Close menu");
  await app.waitUntil(() => !app.shows("id:sidebar-frame"));
  // The press leaves the pointer on the toggle, and a hovered toggle is highlighted (icon-button-chrome.ts
  // `hovered`): move it off before the no-highlight check, which is about the sidebar's open state only.
  await app.hover("id:placeholder-new");
  // The main column owns the corner: the header pads past the traffic lights, the window's toggle beside them.
  expectSidebarToggle(app, { x: 82, y: 8.5 });
  expect(box(app, "screen-header")).toEqual({ x: 0, y: 0, width: 1200, height: 44 });
  await shot(app, "03-collapsed");
  app.dispose();
});

test("shell geometry: session with the side panel, settings", async () => {
  const app = await open(FIXTURE_APP, { ...WINDOW, storage: { "@hoorse:app/last-route": SESSION_ROUTE } });
  await app.waitFor("id:placeholder-session");
  await app.keyboard.press("mod+l");
  await app.waitFor("id:side-panel");
  // DEFAULT_SIDE_PANEL_WIDTH 400 against the right edge with its left border: the border is the 1 pt NSH's
  // split handle takes at 800..801, the panel and its tab bar inside it.
  expect(box(app, "side-panel-column")).toEqual({ x: 801, y: 0, width: 399, height: 800 });
  expect(box(app, "side-panel-tab-bar")).toEqual({ x: 801, y: 0, width: 399, height: 44 });
  expect(box(app, "main-column")).toEqual({ x: 304, y: 0, width: 496, height: 800 });
  await shot(app, "04-side-panel");
  await app.hover("label:Resize side panel");
  await shot(app, "05-side-panel-handle-hover");

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-hosts");
  expect(app.shows("id:sidebar-frame")).toBe(false);
  await shot(app, "06-settings");
  app.dispose();
});

test("shell geometry: welcome", async () => {
  const app = await open(WELCOME_APP, WINDOW);
  await app.waitFor("id:welcome-screen");
  await shot(app, "07-welcome");
  app.dispose();
});