// The shell's geometry, checked by layout everywhere and saved as screenshots where something draws
// (headless runs draw nothing, so there only the layout checks run). In a headless Chrome, no window:
//   nsh test --target web src/app/shell.screenshots.test.tsx     → artifacts/app/*.png
// (`--target macos` draws in a real window on the screen: only when the owner asks.)
import { createShot, boxId as box, WINDOW } from "../testing/screenshot";
import { type App, expect, open, test } from "nsh/test";

const FIXTURE_APP = "./testing/fixture-app.tsx";
const WELCOME_APP = "./testing/welcome-app.tsx";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });

const shot = createShot(200, (_app, name: string) => `artifacts/app/${name}.png`);

/**
 * The sidebar toggle, 28 pt: docked, at the right end of the sidebar's chrome row (304 − 12 − 28, centred in the
 * 43 pt above its border, 4 down with the pane); closed, the window's beside the lights (4 + 78 + 12 − 8, 4 + 1 + (43 − 28) / 2). Headless
  * rounds the half point.
  */
function expectSidebarToggle(app: App, at: { x: number; y: number }) {
  // `aria-expanded` says whether the sidebar is open; HeaderToggleButton draws no highlight for it.
  expect(app.accessibility("id:menu-button")?.expanded).toBe(app.shows("id:sidebar"));
  expect(app.viewStyle("id:menu-button")?.backgroundColor ?? null).toBe(null);
  const toggle = box(app, "menu-button");
  expect(toggle?.x).toBe(at.x);
  expect(Math.abs((toggle?.y ?? 0) - at.y) <= 0.5).toBe(true);
  expect(toggle?.width).toBe(28);
  expect(toggle?.height).toBe(28);
}

test("shell geometry: docked, handle hover, resize, collapsed", async () => {
  using app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:placeholder-new");
  // The panes stand 4 pt off the window's edge and each other (layout/panes.ts): the sidebar's 304
  // (DEFAULT_SIDEBAR_WIDTH) holds its pane and the gaps beside it. Its chrome row has the toggle at its right end;
  // the header is 44 tall.
  expect(box(app, "sidebar-frame")).toEqual({ x: 4, y: 4, width: 300, height: 792 });
  expect(box(app, "sidebar-chrome-row")).toEqual({ x: 4, y: 4, width: 300, height: 44 });
  expect(box(app, "main-pane")).toEqual({ x: 308, y: 4, width: 888, height: 792 });
  expect(app.viewStyle("id:app-shell")?.backgroundColor).toBe("#0c0c0cff");
  expectSidebarToggle(app, { x: 264, y: 11.5 });
  expect(app.shows("id:window-sidebar-toggle")).toBe(false);
  expect(box(app, "screen-header")).toEqual({ x: 308, y: 4, width: 888, height: 44 });
  await shot(app, "01-docked");

  await app.hover("label:Resize sidebar");
  await shot(app, "02-sidebar-handle-hover");
  await app.drag("label:Resize sidebar", { x: 80, y: 0 });
  await app.waitUntil(() => app.layout("id:sidebar")?.width === 383);
  expect(box(app, "screen-header")).toEqual({ x: 388, y: 4, width: 808, height: 44 });

  await app.press("label:Close menu");
  await app.waitUntil(() => !app.shows("id:sidebar-frame"));
  // The press leaves the pointer on the toggle, and a hovered toggle is highlighted: move it off before the
  // no-highlight check, which is about the sidebar's open state only.
  await app.hover("id:placeholder-new");
  // The main column owns the corner: the header pads past the traffic lights, the window's toggle beside them.
  expectSidebarToggle(app, { x: 86, y: 12.5 });
  expect(box(app, "screen-header")).toEqual({ x: 4, y: 4, width: 1192, height: 44 });
  await shot(app, "03-collapsed");
});

test("shell geometry: session with the side panel, settings", async () => {
  using app = await open(FIXTURE_APP, { ...WINDOW, storage: { "@hoorse:app/last-route": SESSION_ROUTE } });
  await app.waitFor("id:placeholder-session");
  await app.keyboard.press("mod+l");
  await app.waitFor("id:side-panel");
  // DEFAULT_SIDE_PANEL_WIDTH 400 at the right: its pane 396, 4 pt off the main one and the window's edge.
  expect(box(app, "side-panel")).toEqual({ x: 800, y: 4, width: 396, height: 792 });
  expect(box(app, "side-panel-tab-bar")).toEqual({ x: 800, y: 4, width: 396, height: 44 });
  expect(box(app, "main-pane")).toEqual({ x: 308, y: 4, width: 488, height: 792 });
  await shot(app, "04-side-panel");
  await app.hover("label:Resize side panel");
  await shot(app, "05-side-panel-handle-hover");

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-hosts");
  expect(app.shows("id:sidebar-frame")).toBe(false);
  await shot(app, "06-settings");
});

test("shell geometry: welcome", async () => {
  using app = await open(WELCOME_APP, WINDOW);
  await app.waitFor("id:welcome-screen");
  await shot(app, "07-welcome");
});