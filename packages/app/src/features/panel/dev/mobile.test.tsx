// The side panel's chrome on an Android phone, an iPad in both orientations and iPad Split View
// (docs/mobile.md): the tab row's touch behavior (the close cross, a long press for a tab's menu), the
// "+" menu, and the compact sheet's header with the open file's actions. It runs the Files feature's fixture
// app (the panel feature registers there); real rendering is the device run:
//   nsh test src/features/panel/dev/mobile.test.tsx
//   scripts/device-test.sh android src/features/panel/dev/mobile.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { pressFile } from "../../files/dev/rows";
import { isDeviceOptionRejection } from "../../../testing/device-options";

const ENTRY = "../../files/dev/Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const ROOT = "/Users/demo/code/aurora";
const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const IPAD = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_LANDSCAPE = { ...IPAD, width: 1194, height: 834 };
const SPLIT_VIEW = { ...IPAD, width: 375 };

const box = (app: App, id: string) => app.layout("id:" + id)!;
/** Native frames round to physical pixels (28 pt is 73.5 px at 420 dpi): compare within half a point. */
const near = (actual: number | undefined, expected: number) => expect(Math.abs((actual ?? Infinity) - expected)).toBeLessThan(0.5);

/** Opens headless at `size`; on a device (`--target`) the app fills the screen instead. */
async function openPanel(size: typeof PHONE | typeof IPAD): Promise<App> {
  const storage = { [ROUTE_KEY]: SESSION_ROUTE };
  let app: App;
  try {
    app = await open(ENTRY, { ...size, storage });
  } catch (error) {
    if (!isDeviceOptionRejection(error)) throw error;
    app = await open(ENTRY, { platform: size.platform, storage });
  }
  await app.waitFor("id:placeholder-session");
  await app.waitFor("id:launch-cover", { state: "gone" });
  // The session here is a placeholder with no header toggle: the shortcut is the same action.
  await app.keyboard.press("mod+l");
  try {
    await app.waitFor("id:file-explorer-row-0", { timeout: 2_000 });
  } catch {
    // A device has no hardware keyboard to carry the shortcut: ask the shell for the Files tab the way Changes' Reveal does.
    await app.host.send("files.reveal", { path: "package.json" });
    await app.waitFor("id:file-explorer-row-0");
  }
  return app;
}

/**
 * `openPanel` for a test of another platform than the device's (an iPad, the Mac): a device run rejects its
 * platform, so the test is not for that device and returns; headless and the matching simulator run it.
 */
async function openPanelIfDevice(size: typeof PHONE | typeof IPAD): Promise<App | null> {
  try {
    return await openPanel(size);
  } catch (error) {
    if (isDeviceOptionRejection(error)) return null;
    throw error;
  }
}

/** Opens a file of the tree's root in its own tab (a second press makes it permanent). */
async function openFile(app: App, name: string): Promise<void> {
  await pressFile(app, name);
  await app.waitFor("role:tab[" + name + "]");
}

const sheetOpen = (app: App) => app.shows("id:side-panel-sheet-header");

test("android phone: the sheet's tab row has Files, Git, the file tabs and a 28 point +; each file tab has a close cross", async () => {
  using app = await openPanel(PHONE);
  expect(sheetOpen(app)).toBe(true);
  expect(app.shows("role:tab[Files]")).toBe(true);
  expect(app.shows("role:tab[Git]")).toBe(true);
  await openFile(app, "package.json");
  // A file tab is 28 tall with its 20 point close cross; the fixed Files and Git tabs have none.
  near(app.layout("role:tab[package.json]")?.height, 28);
  near(app.layout("label:Close package.json")?.width, 20);
  expect(app.shows("label:Close Files")).toBe(false);
  expect(app.shows("label:Close Git")).toBe(false);
  near(box(app, "side-panel-new-tab").width, 28);
  near(box(app, "side-panel-new-tab").height, 28);
  // Tapping the cross closes the tab and the sheet hands over to Git; Files brings the tree back.
  await app.press("label:Close package.json");
  await app.waitFor("role:tab[package.json]", { state: "gone" });
  await app.waitUntil(() => app.accessibility("id:side-panel-tab-git")?.selected === true);
  await app.press("role:tab[Files]");
  await app.waitFor("id:file-explorer-pane");
});

test("android phone: the tab row is the header (no title row) and carries the file's actions and the close X, the actions only on a file", async () => {
  using app = await openPanel(PHONE);
  expect(app.shows("id:file-sheet-actions")).toBe(false);
  await openFile(app, "package.json");
  await app.waitFor("id:file-sheet-actions");
  // The tab names the file once: the sheet has no title row repeating it.
  expect(app.texts().filter((text) => text === "package.json").length).toBe(1);
  // The actions and the close X are 28 pt boxes at the end of the tab row, inside the sheet's header.
  const header = box(app, "side-panel-sheet-header");
  for (const id of ["file-sheet-actions", "side-panel-sheet-close"]) {
    expect(box(app, id).width).toBe(28);
    expect(box(app, id).y).toBeGreaterThanOrEqual(header.y);
    expect(box(app, id).y + box(app, id).height).toBeLessThanOrEqual(header.y + header.height);
  }
  expect(box(app, "file-sheet-actions").x).toBeLessThan(box(app, "side-panel-sheet-close").x);
  // A second file moves the button with the active tab; its path is the second file's.
  await app.press("role:tab[Files]");
  await app.waitFor("id:file-explorer-pane");
  expect(app.shows("id:file-sheet-actions")).toBe(false);
  await pressFile(app, "README.md");
  await app.waitFor("role:tab[README.md]");
  await app.press("id:file-sheet-actions");
  await app.waitFor("id:file-sheet-copy-path");
  await app.press("id:file-sheet-copy-path");
  await app.waitUntil(() => app.clipboard() === ROOT + "/README.md");
});

test("android phone: a long press on a file tab opens its menu", async () => {
  using app = await openPanel(PHONE);
  await openFile(app, "package.json");
  // Held past the 500 ms long press and lifted once the menu is up: the tab's ContextMenu opens on a 400 ms hold, and a
  // release on a fixed schedule can beat it under load.
  await app.dragAndHold("role:tab[package.json]", { x: 0, y: 0 }, { hold: 600 });
  await app.waitFor("id:file-tab-copy-path");
  await app.drop();
  for (const key of ["copy-path", "copy-relative-path", "reveal-in-files"]) expect(app.shows("id:file-tab-" + key)).toBe(true);
  // No Finder and no default app on a phone.
  for (const key of ["reveal", "open-in-default-app"]) expect(app.shows("id:file-tab-" + key)).toBe(false);
  await app.press("id:file-tab-copy-relative-path");
  await app.waitUntil(() => app.clipboard() === "package.json");
});

test("android phone: the anchored + menu offers New Side chat, unavailable without a main chat", async () => {
  using app = await openPanel(PHONE);
  await app.press("id:side-panel-new-tab");
  await app.waitFor("id:side-panel-new-side-chat");
  expect(app.enabled("id:side-panel-new-side-chat")).toBe(false);
  expect(app.shows("text:No main chat to fork")).toBe(true);
  expect(app.shows("role:menuitem[New terminal]")).toBe(false);
});

test("ipad landscape: the panel is a column, so a file's actions stay in its toolbar; the tab row is touch-aware", async () => {
  using app = await openPanelIfDevice(IPAD_LANDSCAPE);
  if (!app) return;
  expect(app.shows("id:side-panel-column")).toBe(true);
  expect(sheetOpen(app)).toBe(false);
  await openFile(app, "package.json");
  expect(app.shows("id:file-sheet-actions")).toBe(false);
  expect(app.layout("label:Close package.json")?.width).toBe(20);
  expect(box(app, "side-panel-new-tab").width).toBe(28);
  // Keep the finger down until the engine opens the context menu.
  await app.dragAndHold("role:tab[package.json]", { x: 0, y: 0 }, { hold: 0 });
  try {
    await app.waitFor("id:file-tab-copy-path");
  } finally {
    await app.drop();
  }
  await app.waitFor("id:file-tab-copy-path");
  expect(app.shows("id:file-tab-open-in-default-app")).toBe(false);
});

test("ipad: Split View and back: the sheet hands over to the column, and the file's actions follow the presentation", async () => {
  using app = await openPanelIfDevice(SPLIT_VIEW);
  if (!app) return;
  await openFile(app, "package.json");
  await app.waitFor("id:file-sheet-actions");
  // Room for the column: the sheet that was up gives way to it, and the file's actions stay in its toolbar.
  await app.setViewport(1194, 834);
  await app.waitFor("id:side-panel-column");
  await app.waitFor("id:side-panel-sheet-header", { state: "gone" });
  expect(app.shows("id:file-sheet-actions")).toBe(false);
  expect(app.shows("role:tab[package.json]")).toBe(true);
  // Narrow again: a column that came from a sheet is the sheet again, with the button.
  await app.setViewport(375, 1194);
  await app.waitFor("id:side-panel-sheet-header");
  await app.waitFor("id:file-sheet-actions");
});

for (const size of [IPAD, SPLIT_VIEW]) {
  test("ipad " + size.width + " wide: the panel opens as a sheet and a file tab gives it the file's actions", async () => {
    using app = await openPanelIfDevice(size);
    if (!app) return;
    expect(sheetOpen(app)).toBe(size.width < 1000);
    await openFile(app, "package.json");
    expect(app.shows("id:file-sheet-actions")).toBe(sheetOpen(app));
  });
}

test("macOS: the column has no file actions button, the cross is hover-only and a right click opens the tab's menu", async () => {
  // A device run rejects the macOS platform: this test is not for that device.
  const mac = await open(ENTRY, { platform: "macos", width: 1200, height: 800, storage: { [ROUTE_KEY]: SESSION_ROUTE } }).catch((error: unknown) => {
    if (isDeviceOptionRejection(error)) return null;
    throw error;
  });
  if (!mac) return;
  using app = mac;
  await app.waitFor("id:placeholder-session");
  await app.keyboard.press("mod+l");
  await app.waitFor("id:file-explorer-row-0");
  await openFile(app, "package.json");
  expect(app.shows("id:file-sheet-actions")).toBe(false);
  await app.rightClick("role:tab[package.json]");
  await app.waitFor("id:file-tab-copy-path");
  expect(app.shows("id:file-tab-reveal")).toBe(true);
  expect(app.shows("id:file-tab-open-in-default-app")).toBe(true);
});
