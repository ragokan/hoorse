// Files on an Android phone, an iPad in both orientations and iPad Split View (docs/mobile.md):
// touch-sized toolbars, long-press for the file actions (no Finder, no default app), the filter's keyboard
// released when a file opens, and the viewer and Markdown preview inside the side panel's sheet. Runs
// headless against the fixture app (Entry.tsx); real rendering is the device run:
//   nsh test src/features/files/dev/mobile.test.tsx
//   scripts/device-test.sh android src/features/files/dev/mobile.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { alertShown, alertTexts, cancelAlerts, confirmAlerts } from "../../../testing/alerts";
import { pressFile, rowOf } from "./rows";
import { isDeviceOptionRejection } from "../../../testing/device-options";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const ROOT = "/Users/demo/code/aurora";
const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const IPAD = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_LANDSCAPE = { ...IPAD, width: 1194, height: 834 };
const SPLIT_VIEW = { ...IPAD, width: 375 };

const box = (app: App, id: string) => app.layout("id:" + id)!;

/** Opens headless at `size`; on a device (`--target`) the app fills the screen instead. */
async function launch(size: typeof PHONE | typeof IPAD): Promise<App> {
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
  return app;
}

/** Opens the side panel on the Files tab and waits for the tree: the sheet or, with room, the column. */
async function openFiles(size: typeof PHONE | typeof IPAD): Promise<App> {
  const app = await launch(size);
  // The session here is a placeholder with no header toggle: the shortcut is the same action.
  await app.keyboard.press("mod+l");
  await app.waitFor("id:file-explorer-pane");
  await app.waitFor("id:file-explorer-row-0");
  return app;
}

const sheetOpen = (app: App) => app.shows("id:side-panel-sheet-header");

test("android phone: the panel is a sheet; the filter and its two buttons share one row of 32 pt boxes (44 pt press areas), the + is 28", async () => {
  using app = await openFiles(PHONE);
  expect(sheetOpen(app)).toBe(true);
  expect(app.shows("id:side-panel-column")).toBe(false);
  // The sheet draws the filter and the two buttons on one row, under 48 points, with 32 point boxes beside the field.
  expect(box(app, "files-pane-header").height).toBeLessThanOrEqual(48);
  for (const id of ["files-hidden-toggle", "files-refresh"]) {
    expect(box(app, id).width).toBe(32);
    expect(box(app, id).height).toBe(32);
    expect(box(app, id).y).toBeGreaterThanOrEqual(box(app, "files-pane-header").y);
  }
  expect(box(app, "files-filter").y).toBeLessThan(box(app, "files-refresh").y + 32);
  // The + is as tall as a tab and square on every layout (buttonControlHeight.xs).
  expect(box(app, "side-panel-new-tab").width).toBe(28);
  expect(box(app, "side-panel-new-tab").height).toBe(28);
  // The Files tab's actions are the file's: none on the tree.
  expect(app.shows("id:file-sheet-actions")).toBe(false);
});

test("android phone: a file opens in the sheet with its touch toolbar; the header's … carries the file's actions", async () => {
  using app = await openFiles(PHONE);
  await pressFile(app, "package.json");
  await app.waitFor("id:file-code-viewer");
  expect(box(app, "file-panel-bar").height).toBe(44);
  expect(box(app, "file-copy-path").width).toBe(44);
  expect(box(app, "file-copy-path").height).toBe(44);
  // The sheet header names the file and gains the "File actions" button; the menu is a sheet of its own.
  await app.waitFor("id:file-sheet-actions");
  expect(app.accessibility("id:file-sheet-actions")?.label).toBe("File actions");
  await app.press("id:file-sheet-actions");
  await app.waitFor("id:file-sheet-copy-path");
  for (const key of ["copy-path", "copy-relative-path", "open-file"]) {
    expect(app.shows("id:file-sheet-" + key)).toBe(key !== "open-file");
  }
  // No Finder and no default app on a phone (the desktop host is missing there). Download is there: the
  // file goes to the share sheet.
  for (const key of ["reveal", "open-in-default-app"]) expect(app.shows("id:file-sheet-" + key)).toBe(false);
  expect(app.shows("id:file-sheet-download")).toBe(true);
  await app.press("id:file-sheet-copy-path");
  await app.waitUntil(() => app.clipboard() === ROOT + "/package.json");
  await app.waitFor("id:file-sheet-copy-path", { state: "gone" });
});

test("android phone: a file tab has its close cross (drawn without hover on touch), and closing the tab hands over to Git", async () => {
  using app = await openFiles(PHONE);
  await pressFile(app, "package.json");
  await app.waitFor("role:tab[package.json]");
  // Drawn on touch without hover (tab-row.tsx showClose = closable && (isHovered || isNative || isCompact)): the
  // device run's screenshot shows it; here it has its 20 point frame in the tab, and the fixed Files and Git tabs have none.
  expect(app.layout("role:tab[package.json]")?.height).toBe(28);
  expect(app.layout("label:Close package.json")?.width).toBe(20);
  expect(app.shows("label:Close Files")).toBe(false);
  expect(app.shows("label:Close Git")).toBe(false);
  await app.press("label:Close package.json");
  await app.waitFor("role:tab[package.json]", { state: "gone" });
  await app.waitUntil(() => app.accessibility("id:side-panel-tab-git")?.selected === true);
  await app.press("role:tab[Files]");
  await app.waitFor("id:file-explorer-pane");
  expect(app.shows("id:file-sheet-actions")).toBe(false);
});

test("android phone: a long press opens the row's file actions, with no Finder or default app", async () => {
  using app = await openFiles(PHONE);
  // Rows: assets, docs, src, .env.example (hidden files are on by default), package.json.
  // Held past the 500 ms long press and lifted once the menu is up: the row's ContextMenu opens on a 400 ms hold, and a
  // release on a fixed schedule can beat it under load.
  await app.dragAndHold("id:file-explorer-row-4", { x: 0, y: 0 }, { hold: 600 });
  await app.waitFor("id:file-explorer-row-4-copy-path");
  await app.drop();
  // The tree's own row (NSH Tree) carries the selection.
  expect(app.accessibility("label:package.json")?.selected).toBe(true);
  for (const key of ["open-file", "copy-path", "copy-relative-path", "delete"]) expect(app.shows("id:file-explorer-row-4-" + key)).toBe(true);
  for (const key of ["reveal", "open-in-default-app"]) expect(app.shows("id:file-explorer-row-4-" + key)).toBe(false);
  // Delete is one touch target tall (44 pt) in the sheet.
  expect(box(app, "file-explorer-row-4-delete").height).toBe(44);
  await app.press("id:file-explorer-row-4-copy-relative-path");
  await app.waitUntil(() => app.clipboard() === "package.json");
  // A folder has no Open file, and collapses once it is open.
  await app.dragAndHold("id:file-explorer-row-2", { x: 0, y: 0 }, { hold: 600 });
  await app.waitFor("id:file-explorer-row-2-copy-path");
  await app.drop();
  expect(app.shows("id:file-explorer-row-2-open-file")).toBe(false);
  // Delete is offered on a folder row too, one touch target tall.
  expect(app.shows("id:file-explorer-row-2-delete")).toBe(true);
  expect(box(app, "file-explorer-row-2-delete").height).toBe(44);
  // Nor Zed: the editors are the Mac app's (the platform contract), though a headless phone run's
  // runtime is a Mac (`process.platform`).
  for (const key of ["open-in-zed", "reveal"]) expect(app.shows("id:file-explorer-row-2-" + key)).toBe(false);
});

test("android phone: Delete in the long-press menu asks in the system alert with the Trash wording, Cancel keeps the file, Move to Trash removes it", async () => {
  using app = await openFiles(PHONE);
  await app.host.send("files.delete-moves-to-trash", { enabled: true });
  const openDelete = async () => {
    await app.dragAndHold("id:file-explorer-row-4", { x: 0, y: 0 }, { hold: 600 });
    await app.waitFor("id:file-explorer-row-4-delete");
    await app.drop();
    await app.press("id:file-explorer-row-4-delete");
    await alertShown(app);
  };
  cancelAlerts(app);
  await openDelete();
  expect(alertTexts(app)).toContain("Move package.json to the Trash?");
  expect(alertTexts(app)).toContain("You can restore it from the Trash.");
  expect(alertTexts(app)).toContain("Move to Trash");
  expect(app.shows("label:package.json")).toBe(true);
  confirmAlerts(app);
  await openDelete();
  await app.waitUntil(() => !app.shows("label:package.json"));
  await app.waitFor("text:Moved package.json to the Trash");
});

test("android phone: a folder that cannot be read says so inside the sheet, which covers the shell's toasts", async () => {
  using app = await openFiles(PHONE);
  await app.host.send("files.fail-list", { path: "src" });
  await app.press("label:src");
  await app.waitFor("id:file-explorer-pane >> text:Could not open the folder src");
});

test("android phone: a result of the filter opens its file in the sheet", async () => {
  using app = await openFiles(PHONE);
  await app.type("id:files-filter", "backoff");
  await app.waitFor("id:files-filter-result-src/retry/backoff.ts");
  await app.press("id:files-filter-result-src/retry/backoff.ts");
  await app.waitFor("role:tab[backoff.ts]");
  await app.waitFor("id:file-code-viewer");
  await app.waitFor("id:file-sheet-actions");
});

test("android phone: a line target scrolls the code to the line", async () => {
  using app = await openFiles(PHONE);
  await app.host.send("files.openLine", { path: "docs/paged.ts", lineStart: 1500 });
  await app.waitFor("id:file-code-editor");
  // The Editor reveals the line: its row is in the box.
  const rowInView = (text: string) => {
    const row = app.layout(`text:${text}`);
    const box = app.layout("id:file-code-editor");
    return Boolean(row && box && row.y >= box.y && row.y < box.y + box.height);
  };
  await app.waitUntil(() => rowInView("export const row1500 = 1500;"));
});

for (const size of [PHONE, SPLIT_VIEW]) {
  test(size.platform + " " + size.width + " wide: Markdown Preview reads in 12 point margins and keeps its front matter table", async () => {
    using app = await openFiles(size);
    await app.press("label:docs");
    await app.waitFor("label:plan.md");
    await pressFile(app, "plan.md");
    await app.waitFor("id:markdown-front-matter");
    // px-3 (12) from the sheet's edge below 600 points; the frame is as wide as what is left.
    const frame = box(app, "markdown-preview-frame");
    expect(frame.x).toBe(12);
    expect(frame.width).toBe(size.width - 24);
  });
}

for (const size of [IPAD, IPAD_LANDSCAPE]) {
  test("ipad " + size.width + "×" + size.height + ": the toolbar is touch-sized and the file's actions follow the presentation", async () => {
    using app = await openFiles(size);
    // The sheet (the narrower iPad) takes the phone's one-row 32 point toolbar; the column keeps the touch device's
    // 44 point controls (isNative).
    if (sheetOpen(app)) {
      expect(box(app, "files-pane-header").height).toBeLessThanOrEqual(48);
      expect(box(app, "files-hidden-toggle").width).toBe(32);
    } else {
      expect(box(app, "files-pane-header").height).toBe(44);
      expect(box(app, "files-hidden-toggle").width).toBe(44);
    }
    await pressFile(app, "package.json");
    await app.waitFor("id:file-code-viewer");
    expect(box(app, "file-panel-bar").height).toBe(44);
    // The "File actions" button is the sheet's: the column's file has its toolbar alone.
    expect(app.shows("id:file-sheet-actions")).toBe(sheetOpen(app));
    expect(app.layout("label:Close package.json")?.width).toBe(20);
  });
}

test("ipad split view 375 wide: the panel is a sheet and the file's actions are in its header", async () => {
  using app = await openFiles(SPLIT_VIEW);
  expect(sheetOpen(app)).toBe(true);
  await pressFile(app, "package.json");
  await app.waitFor("id:file-sheet-actions");
  expect(box(app, "file-panel-bar").height).toBe(44);
});

test("macOS keeps the pointer sizes: a 44 point toolbar, 20 point buttons, Finder and the default app in the menu", async () => {
  using app = await open(ENTRY, { platform: "macos", width: 1200, height: 800, storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  await app.waitFor("id:placeholder-session");
  await app.keyboard.press("mod+l");
  await app.waitFor("id:file-explorer-row-0");
  expect(box(app, "files-pane-header").height).toBe(44);
  expect(box(app, "files-hidden-toggle").width).toBe(20);
  expect(box(app, "side-panel-new-tab").width).toBe(28);
  expect(app.shows("id:file-sheet-actions")).toBe(false);
  await pressFile(app, "package.json");
  await app.waitFor("id:file-code-viewer");
  expect(box(app, "file-panel-bar").height).toBe(44);
  expect(box(app, "file-copy-path").width).toBe(20);
  await app.rightClick("label:package.json");
  await app.waitFor("role:menu");
  expect(app.shows("role:menuitem[Reveal in Finder]")).toBe(true);
  expect(app.shows("role:menuitem[Open in default app]")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("role:menu"));
  // A folder opens in Zed on the Mac, and no menu offers any other editor.
  await app.press("id:side-panel-tab-files");
  await app.waitFor("label:docs");
  await app.rightClick(rowOf(app, "docs"));
  await app.waitFor("role:menu");
  expect(app.shows("role:menuitem[Open in Zed]")).toBe(true);
  expect(app.texts().filter((text) => text.startsWith("Open in "))).toEqual(["Open in Zed"]);
});
