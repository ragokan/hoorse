// Headless tests of the Command Center over the integrated app (dev/FixtureApp.tsx: every feature
// registered, as App.tsx does), for what needs other features: the host chooser (add-project's
// `chooseHost`) with the fixture's two hosts, and Usage (`usage.open`).
// The end of this file covers the Command Center on touch layouts (docs/mobile.md) on the
// palette's own entry: an Android phone (compact, native: a bottom sheet with 44 pt rows), the
// iPad's wide layout (the panel, desktop rows), and the Mac, which keeps the Keyboard shortcuts row.
//   nsh test src/features/palette/dev/integrated.test.tsx

import { type App, expect, open, test } from "nsh/test";
import { alertShown, alertTexts, cancelAlerts, confirmAlerts } from "../../../testing/alerts";
import { pressFile } from "../../files/dev/rows";
import { warmUp } from "../../../testing/warm-up";
import { commandCenterTabHitSlop } from "../ui/CommandCenter";

const FIXTURE_APP = "../../../../dev/FixtureApp.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 1200, height: 800 };
const ENTRY = "./Entry.tsx";
const ANDROID = { clock: {}, platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const IPAD_LANDSCAPE = { clock: {}, platform: "ios" as const, width: 1194, height: 834, safeArea: { top: 24, bottom: 20 } };
const NEW_SESSION_ROW = "id:command-center-result-root:new-session";

await warmUp(FIXTURE_APP, WINDOW);
await warmUp(ENTRY, ANDROID);

async function launched(app: App) {
  await app.waitFor("id:launch-cover", { state: "gone" });
}

/** Cmd+P opens the Command Center (the sidebar's Search row is gone). */
async function openPalette(app: App) {
  await launched(app);
  await app.keyboard.press("mod+p");
  await app.waitFor("id:command-center-input");
}

async function runFromPalette(app: App, query: string, resultId: string) {
  await searchPalette(app, query);
  await app.waitFor(`id:command-center-result-${resultId}`);
  await app.keyboard.press("enter");
}

/** The new-session form's host (its Host combobox's value). */
const pickerHost = (app: App) => app.accessibility("id:host-picker-trigger")?.value ?? "";

test("with two hosts and none on the route, New session asks which host and opens on the one chosen", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:sidebar-history");
  await app.press("id:sidebar-history");
  await app.waitFor("id:sessions-content");
  await runFromPalette(app, "new session", "root:new-session");
  await app.waitFor("id:host-chooser");
  // Escape on the chooser opens nothing: History is still there.
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:host-chooser"));
  expect(app.shows("id:history-screen")).toBe(true);
  await runFromPalette(app, "new session", "root:new-session");
  await app.waitFor("id:host-chooser");
  expect(app.shows("id:command-center-input")).toBe(false);
  expect(app.accessibility("id:host-chooser")?.name).toBe("New session");
  expect(app.shows("id:host-chooser-row-local")).toBe(true);
  expect(app.shows("id:host-chooser-row-buildbox")).toBe(true);
  await app.press("id:host-chooser-row-buildbox");
  await app.waitUntil(() => !app.shows("id:host-chooser"));
  await app.waitUntil(() => pickerHost(app) === "Build box");
  app.dispose();
});

test("on a session route New session opens on that host without asking", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.wait(200);
  await runFromPalette(app, "new session", "root:new-session");
  await app.waitUntil(() => pickerHost(app) === "studio");
  expect(app.shows("id:host-chooser")).toBe(false);
  // The route's folder comes along (buildNewSessionRoute's folder).
  expect(app.texts()).toContain("Aurora");
  app.dispose();
});

test("settings search: a page's keywords find it, and Sidebar is no settings page", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:sidebar-history");
  await searchPalette(app, "sidebar");
  // The sidebar toggle matches; no settings page does.
  await app.waitFor("text:Toggle left sidebar");
  expect(app.shows("id:command-center-result-root:settings:sidebar")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
  await runFromPalette(app, "local daemon", "root:settings:hosts");
  await app.waitFor("id:command-center-input", { state: "gone" });
  await app.waitFor("text:Saved hosts");
  app.dispose();
});

test("Settings' Search button opens the Command Center, and closing it gives the shortcuts back", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:sidebar-history");
  await runFromPalette(app, "local daemon", "root:settings:hosts");
  await app.waitFor("id:command-center-input", { state: "gone" });
  await app.waitFor("id:settings-search");
  await app.press("id:settings-search");
  await app.waitFor("id:command-center-input");
  await app.keyboard.press("escape");
  await app.waitFor("id:command-center-input", { state: "gone" });
  // Escape again closes Settings: `settings.close` runs only while the Command Center is closed
  // (defaults.ts, `commandCenter: false`), so it proves the shell's open flag closed with the palette.
  await app.keyboard.press("escape");
  await app.waitFor("id:settings-screen", { state: "gone" });
  app.dispose();
});

test("a host page asks which host off a host route and opens the chosen host's page", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:sidebar-history");
  await app.press("id:sidebar-history");
  await app.waitFor("id:sessions-content");
  await runFromPalette(app, "mcp", "root:host:mcp");
  await app.waitFor("id:host-chooser");
  expect(app.shows("id:host-chooser-row-local")).toBe(true);
  expect(app.shows("id:host-chooser-row-buildbox")).toBe(true);
  await app.press("id:host-chooser-row-local");
  await app.waitUntil(() => !app.shows("id:host-chooser") && !app.shows("id:history-screen"));
  app.dispose();
});

test("Usage lists while usage.open is registered and opens the Usage modal", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await runFromPalette(app, "usage", "root:usage");
  await app.waitFor("id:usage-modal");
  expect(app.shows("id:command-center-input")).toBe(false);
  app.dispose();
});

const REWIND = "id:command-center-result-session-rewind:rewind:latest";
const REWIND_FILES = "id:command-center-result-session-rewind:rewind:latest:files";
/** ses_fx_idle's one turn (the fixture's shortTurn). */
const IDLE_PROMPT = "How do events flow from the API to the workers?";

async function searchPalette(app: App, query: string) {
  await app.keyboard.press("mod+p");
  await app.waitFor("id:command-center-input");
  await app.type("id:command-center-input", query);
}

test("Rewind latest turn lists on a query for the open session, asks first, rewinds, and restores the prompt", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor(`text:${IDLE_PROMPT}`);
  // visibility "query": not on the empty palette.
  await app.keyboard.press("mod+p");
  await app.waitFor("id:command-center-input");
  expect(app.shows(REWIND)).toBe(false);
  await app.type("id:command-center-input", "rewind");
  await app.waitFor(REWIND);
  await app.waitFor(REWIND_FILES);
  expect(app.accessibility(REWIND)?.name).toContain("Rewind latest turn");
  expect(app.accessibility(REWIND)?.name).toContain("This action cannot be undone");
  expect(app.accessibility(REWIND_FILES)?.name).toContain("Rewind latest turn and files");
  // Cancel keeps the turn.
  cancelAlerts(app);
  await app.press(REWIND);
  await alertShown(app);
  expect(alertTexts(app)).toContain("Rewind latest turn?");
  expect(alertTexts(app)).toContain("This action cannot be undone.");
  expect(app.shows(`text:${IDLE_PROMPT}`)).toBe(true);
  // "and files" asks its own question; Rewind stages and commits, and the turn leaves the timeline.
  await searchPalette(app, "rewind");
  await app.waitFor(REWIND_FILES);
  // Nothing is rewound before the answer: the composer is empty until the alert is confirmed.
  expect(app.value("id:message-input")).toBe("");
  confirmAlerts(app);
  await app.press(REWIND_FILES);
  await alertShown(app);
  expect(alertTexts(app)).toContain("Rewind latest turn and files?");
  // The session screen's rewind (openSessionRewind): the turn leaves the timeline, its prompt goes back into
  // the empty composer, and the composer has the focus, its caret after the text.
  await app.waitUntil(() => app.value("id:message-input") === IDLE_PROMPT);
  // The timeline's prompt row (its rewind menu) is gone; the text now shows only in the composer.
  await app.waitUntil(() => app.count("id:rewind-menu-trigger") === 0);
  await app.keyboard.press("x");
  await app.waitUntil(() => app.value("id:message-input") === `${IDLE_PROMPT}x`);
  // Nothing left to rewind.
  await searchPalette(app, "rewind");
  await app.waitFor("id:command-center-results");
  expect(app.shows(REWIND)).toBe(false);
  app.dispose();
});

test("no rewind rows while the session runs or on History's read-only open", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_working");
  await app.press("id:sidebar-session-row-ses_fx_working");
  await app.waitUntil(() => app.accessibility("id:sidebar-session-row-ses_fx_working")?.selected === true);
  await searchPalette(app, "rewind");
  await app.waitFor("id:command-center-results");
  expect(app.shows(REWIND)).toBe(false);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
  // Archive the idle session, then open it from History: read-only (`archived: true`), its turn still there.
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.press("role:menuitem[Archive]");
  await app.waitUntil(() => !app.shows("id:sidebar-session-row-ses_fx_idle"));
  await app.press("id:sidebar-history");
  await app.waitFor("id:sessions-content");
  await app.waitFor("id:session-ses_fx_idle");
  await app.press("id:session-ses_fx_idle");
  await app.waitFor(`text:${IDLE_PROMPT}`);
  await searchPalette(app, "rewind");
  await app.waitFor("id:command-center-results");
  expect(app.shows(REWIND)).toBe(false);
  app.dispose();
});

test("folder rows follow the focused panel tab: Copy file path with a file tab, Copy folder path and branch name on the session", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.wait(200);

  // The chat has the focus: the folder's own rows, and no file row.
  await runFromPalette(app, "copy folder path", "folder:folder:copy-path");
  await app.waitUntil(() => app.clipboard() === "/Users/demo/code/aurora");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
  await searchPalette(app, "copy file path");
  await app.wait(200);
  expect(app.count("id:command-center-result-folder:tab:copy-file-path")).toBe(0);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
  await runFromPalette(app, "copy branch name", "folder:folder:copy-branch-name");
  await app.waitUntil(() => app.clipboard() === "main");
  await app.waitUntil(() => !app.shows("id:command-center-input"));

  // A file tab opened and pressed in the panel: the panel has the focus, and its file is the one to copy.
  await app.keyboard.press("mod+shift+e");
  await app.waitFor("id:file-explorer-pane");
  await pressFile(app, "README.md");
  await app.waitFor("role:tab[README.md]");
  await runFromPalette(app, "copy file path", "folder:tab:copy-file-path");
  await app.waitUntil(() => app.clipboard() === "README.md");
  app.dispose();
});

test("Rename from the palette opens the rename sheet, and Escape dismisses it", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.wait(200);
  await runFromPalette(app, "rename", "folder:session:rename");
  await app.waitFor("id:sidebar-session-rename-modal-ses_fx_idle-input");
  // Nothing is edited in the sidebar row itself.
  expect(app.count("id:sidebar-session-rename-ses_fx_idle")).toBe(0);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:sidebar-session-rename-modal-ses_fx_idle-input"));
  app.dispose();
});

test("Android phone: the Command Center is a bottom sheet with 44 pt rows; no Keyboard shortcuts row", async () => {
  const app = await open(ENTRY, ANDROID);
  await openPalette(app);
  // The sheet has no panel backdrop of its own (PanelDialogPanel's); the list rows are touch-tall.
  expect(app.count("id:command-center-backdrop")).toBe(0);
  await app.waitFor(NEW_SESSION_ROW);
  expect(app.layout(NEW_SESSION_ROW)!.height).toBe(44);
  // No shortcut chips without a hardware keyboard (a hardware keyboard is never reported on iOS and Android).
  expect(app.texts().filter((text) => text.includes("⌘"))).toEqual([]);
  await app.type("id:command-center-input", "keyboard");
  await app.wait(200);
  expect(app.count("id:command-center-result-root:keyboard-shortcuts")).toBe(0);
  app.dispose();
});

test("iPad (wide, touch): the Command Center is the panel with desktop rows; still no Keyboard shortcuts row", async () => {
  const app = await open(ENTRY, IPAD_LANDSCAPE);
  await openPalette(app);
  expect(app.shows("id:command-center-backdrop")).toBe(true);
  await app.waitFor(NEW_SESSION_ROW);
  expect(app.layout(NEW_SESSION_ROW)!.height).toBe(32);
  expect(app.texts().filter((text) => text.includes("⌘"))).toEqual([]);
  await app.type("id:command-center-input", "keyboard");
  await app.wait(200);
  expect(app.count("id:command-center-result-root:keyboard-shortcuts")).toBe(0);
  app.dispose();
});

test("the Mac keeps the Keyboard shortcuts row", async () => {
  const app = await open(ENTRY, WINDOW);
  await openPalette(app);
  await app.waitFor(NEW_SESSION_ROW);
  expect(app.texts().some((text) => text.includes("⌘"))).toBe(true);
  await app.type("id:command-center-input", "keyboard");
  await app.waitFor("id:command-center-result-root:keyboard-shortcuts");
  app.dispose();
});

test("Android phone: History rows stack and show their actions without hover", async () => {
  const app = await open(ENTRY, ANDROID);
  await launched(app);
  await app.waitFor("id:sidebar-history");
  await app.press("id:sidebar-history");
  await app.waitFor("id:history-row-meta-ses_fx_archived_done");
  expect(app.viewStyle("id:history-delete-ses_fx_archived_done")?.effectiveOpacity).toBe(1);
  app.dispose();
});

test("Android phone: the Command Center can jump to an earlier prompt in the open session", async () => {
  using app = await open(ENTRY, { ...ANDROID, storage: { "@hoorse:dev/palette-session": "session" } });
  await launched(app);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("id:session-composer");
  await app.waitUntil(() => !app.shows("id:mobile-panel-agent-list"));
  await app.waitFor("id:header-menu-button");
  await app.press("id:header-menu-button");
  await openPalette(app);
  await app.type("id:command-center-input", "jump");
  const jump = "id:command-center-result-prompt-jump:ses_fx_idle:jump";
  await app.waitFor(jump);
  await app.press(jump);
  await app.waitFor("id:command-center-input", { state: "gone" });
  await app.waitFor("id:prompt-jump");
});

test("Android phone: the compact Command Center pads its 60 % rest so the last result is reachable", async () => {
  using app = await open(ENTRY, ANDROID);
  await openPalette(app);
  await app.waitFor("id:command-center-results");
  // The panel is as tall as the 90 % detent (824 of 915); the part below the 60 % rest (549) is hidden below the
  // visible bottom, so a 275 pt spacer follows the results for the list to scroll the last one into view.
  const pad = app.layout("id:command-center-bottom-pad");
  const padHeight = Math.round(915 * 0.9) - Math.round(915 * 0.6);
  expect(pad).not.toBeNull();
  expect(Math.abs(pad!.height - padHeight)).toBeLessThan(1);
  await app.scroll("id:command-center-results", 100_000);
  await app.wait(100);
  const after = app.layout("id:command-center-bottom-pad")!;
  const visibleBottom = 915 - Math.round(915 * 0.9) + Math.round(915 * 0.6);
  console.log(`command center pad y ${after.y.toFixed(1)} (visible bottom ${visibleBottom})`);
  // The frame's bottom safe inset (24 pt) pads the end of the visible frame, as it did before the panel-sized frame.
  expect(Math.abs(after.y - (visibleBottom - 24))).toBeLessThan(2);
});

test("Android phone: the compact Command Center keeps its No matches line when the sheet has a bottom pad", async () => {
  using app = await open(ENTRY, ANDROID);
  await openPalette(app);
  await app.type("id:command-center-input", "zzzznotfound");
  // A phone's keyboard is up while typing: the sheet stands on it, and the line shows above it.
  await app.setKeyboardHeight(300);
  await app.waitUntil(() => app.shows("id:command-center-empty"));
  expect(app.texts()).toContain("No matches");
  // Without it the sheet rests at 60 %: the line stands above the part of the sheet below the screen's edge.
  await app.setKeyboardHeight(0);
  await app.wait(300);
  expect(app.count("id:command-center-bottom-pad")).toBe(0);
  const line = app.layout("id:command-center-empty")!;
  expect(line.y + line.height).toBeLessThan(915 - 24 + 1);
  expect(app.shows("id:command-center-empty")).toBe(true);
});

test("Command Center tabs: All is at least 44 wide on a phone and reaches 28 via slop on the Mac", async () => {
  for (const [width, height] of [[411, 923], [384, 832]] as const) {
    const app = await open(ENTRY, { clock: {}, platform: "android" as const, width, height, safeArea: { top: 24, bottom: 24 } });
    await openPalette(app);
    for (const id of ["command-center-tab-all", "command-center-tab-workspaces", "command-center-tab-actions"]) {
      expect(app.layout(`id:${id}`)!.width).toBeGreaterThanOrEqual(44);
    }
    expect(commandCenterTabHitSlop("touch")).toBeUndefined();
    app.dispose();
  }
  const mac = await open(ENTRY, { clock: {}, platform: "macos" as const, width: 1280, height: 800 });
  await openPalette(mac);
  const all = mac.layout("id:command-center-tab-all")!;
  expect(all.width).toBe(22);
  const slop = commandCenterTabHitSlop("pointer")!;
  expect(slop).toEqual({ left: 3, right: 3 });
  expect(all.width + (slop.left ?? 0) + (slop.right ?? 0)).toBeGreaterThanOrEqual(28);
  mac.dispose();
});

test("Android phone: no Command Center option is unnamed in the accessibility tree", async () => {
  using app = await open(ENTRY, ANDROID);
  await openPalette(app);
  await app.type("id:command-center-input", "settings");
  await app.waitFor("id:command-center-results");
  await app.wait(300);
  const unnamed: string[] = [];
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const n = node as { role?: string | null; label?: string | null; name?: string; children?: unknown[] };
    if (n.role === "option" && !(n.label ?? "").trim() && !(n.name ?? "").trim()) unnamed.push(n.role);
    for (const child of n.children ?? []) visit(child);
  };
  visit(app.accessibility());
  expect(unnamed).toEqual([]);
  app.dispose();
});
