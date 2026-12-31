// Headless tests of the Command Center over the fixture Core: open and close, tabs and their keys,
// the keyboard list, ranking, session search, the Files tab and scope (fixture searcher, error
// state), Mark All as Read.
//   nsh test src/features/palette/dev/palette.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { STORAGE_KEYS } from "../../../app/storage";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
// Entry.tsx's FILES_SCENARIO_KEY, FILES_SCOPE_DEV_KEY, SELECTION_STAGE_DEV_KEY and SELECTION_RAN_KEY (importing the entry
// would mount it here).
const FILES_SCENARIO_KEY = "@hoorse:dev/palette-files";
const FILES_SCOPE_DEV_KEY = "mod+alt+p";
const SELECTION_STAGE_DEV_KEY = "mod+alt+l";
const SELECTION_RAN_KEY = "@hoorse:dev/palette-ran";

async function openPalette(app: App) {
  await app.keyboard.press("mod+p");
  await app.waitFor("id:command-center-input");
}

/** The fixture app once the sidebar shows, with the Command Center open. */
async function openIdlePalette() {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await openPalette(app);
  return app;
}

function selectedTab(app: App): string | undefined {
  for (const tab of ["all", "workspaces", "files", "actions"]) {
    if (!app.shows(`id:command-center-tab-${tab}`)) continue;
    if (app.accessibility(`id:command-center-tab-${tab}`)?.selected) return tab;
  }
  return undefined;
}

test("mod+p opens the Command Center with All, Workspaces and Actions; Escape and mod+p close it", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  expect(app.shows("id:command-center-input")).toBe(false);
  await openPalette(app);
  expect(app.shows("id:command-center-tab-all")).toBe(true);
  expect(app.shows("id:command-center-tab-workspaces")).toBe(true);
  expect(app.shows("id:command-center-tab-actions")).toBe(true);
  // Files needs a folder in context: the draft route has none.
  expect(app.shows("id:command-center-tab-files")).toBe(false);
  expect(selectedTab(app)).toBe("all");
  const texts = app.texts();
  expect(texts).toContain("Recent workspaces");
  expect(texts).toContain("Actions");
  expect(texts).toContain("Keyboard shortcuts");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
  await openPalette(app);
  await app.keyboard.press("mod+p");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
});

// Trustme's faces fill the same places (src/trustme/agents/icon.tsx); Hoorse's rows keep their marks.
test("a session row has the OpenCode mark, a folder row its project's tile, each with its status mark", async () => {
  using app = await openIdlePalette();
  await app.press("id:command-center-tab-workspaces");
  await app.waitFor("id:project-icon-fallback");
  await app.waitFor("id:command-center-status-needs_input");
  for (const face of ["needs", "review", "failed", "working", "waiting", "idle", "done"]) expect([face, app.count("id:agent-face-" + face)]).toEqual([face, 0]);
});

// With agents running, rows change all the time: the list stays where the user scrolled it.
test("a live update leaves a scrolled list where it is", async () => {
  using app = await openIdlePalette();
  const results = "id:command-center-results";
  const y = () => app.layout(`${results} >> text:Keyboard shortcuts`)?.y;
  await app.scroll(results, 100_000);
  await app.wait(100);
  const scrolled = y();
  await app.host.send("dev.palette.emit", { type: "session.renamed", data: { sessionID: "ses_fx_idle", title: "Explain the event bus, renamed" } });
  await app.waitFor("text:Explain the event bus, renamed");
  await app.wait(200);
  expect(y()).toBe(scrolled);
});

// Command scrolls to the highlighted row when that row's place changes, so rows keep their places while it is open.
test("rows keep their places while it is open: activity elsewhere neither reorders them nor scrolls", async () => {
  using app = await openIdlePalette();
  const results = "id:command-center-results";
  const y = () => app.layout(`${results} >> text:Keyboard shortcuts`)?.y;
  const folders = () => {
    const texts = app.texts();
    const from = texts.indexOf("Recent workspaces");
    return texts.slice(from, texts.indexOf("Actions", from)).filter((text) => ["signal-lab", "aurora", "harbor-api"].includes(text));
  };
  expect(folders()).toEqual(["signal-lab", "aurora", "harbor-api"]);
  await app.scroll(results, 100_000);
  await app.wait(100);
  const scrolled = y();
  // A turn starts in harbor-api: it is now the most recent folder.
  await app.host.send("dev.palette.emit", { type: "session.execution.started", data: { sessionID: "ses_fx_failed" } });
  await app.wait(300);
  expect(y()).toBe(scrolled);
  expect(folders()).toEqual(["signal-lab", "aurora", "harbor-api"]);
  // The next opening sorts them afresh.
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
  await openPalette(app);
  await app.waitUntil(() => folders()[0] === "harbor-api");
});

test("a press on the backdrop closes it", async () => {
  using app = await openIdlePalette();
  await app.press("id:command-center-backdrop", { position: { x: 20, y: 20 } });
  await app.waitUntil(() => !app.shows("id:command-center-input"));
});

test("Tab and Shift+Tab cycle the tabs; the placeholder follows; Backspace on an empty query goes back to All", async () => {
  using app = await openIdlePalette();
  expect(app.accessibility("id:command-center-input")?.label).toBe("Search commands, files, folders, and sessions...");
  await app.keyboard.press("tab");
  await app.waitUntil(() => selectedTab(app) === "workspaces");
  expect(app.accessibility("id:command-center-input")?.label).toBe("Search folders and sessions...");
  await app.keyboard.press("tab");
  await app.waitUntil(() => selectedTab(app) === "actions");
  expect(app.accessibility("id:command-center-input")?.label).toBe("Search actions...");
  expect(app.texts()).not.toContain("Recent workspaces");
  await app.keyboard.press("tab");
  await app.waitUntil(() => selectedTab(app) === "all");
  await app.keyboard.press("shift+tab");
  await app.waitUntil(() => selectedTab(app) === "actions");
  await app.keyboard.press("backspace");
  await app.waitUntil(() => selectedTab(app) === "all");
  // A press on a tab selects it too.
  await app.press("id:command-center-tab-workspaces");
  await app.waitUntil(() => selectedTab(app) === "workspaces");
  // With a query, Backspace edits it and keeps the tab.
  await app.type("id:command-center-input", "a");
  await app.keyboard.press("backspace");
  await app.wait(100);
  expect(selectedTab(app)).toBe("workspaces");
});

test("Down and Up move the active row; Enter runs it (Keyboard shortcuts opens the help)", async () => {
  using app = await openIdlePalette();
  await app.press("id:command-center-tab-actions");
  await app.waitUntil(() => selectedTab(app) === "actions");
  // Add project, New session, Keyboard shortcuts, ...
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  await app.keyboard.press("up");
  await app.keyboard.press("enter");
  await app.waitFor("id:keyboard-shortcuts-dialog");
  expect(app.shows("id:command-center-input")).toBe(false);
});

test("a query with a word from a folder's name and another from one of its sessions' titles finds the folder", async () => {
  using app = await openIdlePalette();
  await app.type("id:command-center-input", "aurora jittered");
  await app.waitUntil(() => !app.texts().includes("Recent workspaces"));
  await app.waitFor("text:Folders");
  expect(app.count("id:command-center-folder-subtitle")).toBeGreaterThan(0);
});

test("a query ranks matches first and Enter runs the top one (History)", async () => {
  using app = await openIdlePalette();
  await app.type("id:command-center-input", "history");
  await app.waitFor("id:command-center-result-root:history");
  expect(app.texts()).not.toContain("Recent workspaces");
  await app.keyboard.press("enter");
  await app.waitFor("id:history-screen");
  expect(app.shows("id:command-center-input")).toBe(false);
});

test("archive does not find History: the Command Center's History action keeps its earlier keywords", async () => {
  using app = await openIdlePalette();
  // A positive control first: the History result is there for its own title.
  await app.type("id:command-center-input", "history");
  await app.waitFor("id:command-center-result-root:history");
  await app.clear("id:command-center-input");
  for (const query of ["archive", "archived"]) {
    await app.type("id:command-center-input", query);
    await app.wait(300);
    expect(app.shows("id:command-center-result-root:history")).toBe(false);
    await app.clear("id:command-center-input");
  }
});

test("a query with no match shows No matches", async () => {
  using app = await openIdlePalette();
  await app.type("id:command-center-input", "zzqqxxjj");
  await app.waitFor("id:command-center-empty");
  expect(app.texts()).toContain("No matches");
});

test("sessions are searchable; a press opens the session", async () => {
  using app = await openIdlePalette();
  await app.type("id:command-center-input", "event bus");
  await app.waitFor("id:command-center-session-local:ses_fx_idle");
  await app.press("id:command-center-session-local:ses_fx_idle");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
  await app.waitUntil(() => app.accessibility("id:sidebar-session-row-ses_fx_idle")?.selected === true);
});

test("with a session open the Files tab lists its folder's files; Backspace on an empty query goes back to All", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await openPalette(app);
  await app.waitFor("id:command-center-tab-files");
  await app.press("id:command-center-tab-files");
  await app.waitFor("id:command-center-file-row-src/app/main.tsx");
  // The chip belongs to the Files scope (`command-center.files`), not to the tab.
  expect(app.shows("id:command-center-files-scope")).toBe(false);
  expect(app.accessibility("id:command-center-input")?.label).toBe("Search files...");
  await app.type("id:command-center-input", "sess");
  await app.waitFor("id:command-center-file-row-src/server/session-store.ts");
  await app.waitUntil(() => !app.shows("id:command-center-file-row-README.md"));
  await app.clear("id:command-center-input");
  await app.keyboard.press("backspace");
  await app.waitUntil(() => selectedTab(app) === "all");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
  await app.keyboard.press(FILES_SCOPE_DEV_KEY);
  await app.waitFor("id:command-center-files-scope");
  expect(selectedTab(app)).toBe("files");
  await app.waitFor("id:command-center-file-row-src/app/main.tsx");
  await app.press("id:command-center-files-scope");
  await app.waitUntil(() => selectedTab(app) === "all");
  expect(app.shows("id:command-center-files-scope")).toBe(false);
  // Backspace on an empty query leaves the scope too.
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
  await app.keyboard.press(FILES_SCOPE_DEV_KEY);
  await app.waitFor("id:command-center-files-scope");
  await app.keyboard.press("backspace");
  await app.waitUntil(() => !app.shows("id:command-center-files-scope"));
  expect(selectedTab(app)).toBe("all");
});

test("a failing file search shows its error and hides No matches", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [FILES_SCENARIO_KEY]: "error" } });
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await openPalette(app);
  await app.waitFor("id:command-center-tab-files");
  await app.press("id:command-center-tab-files");
  await app.waitFor("id:command-center-file-search-error");
  expect(app.texts()).toContain("Error: File search is not available on this host");
  expect(app.shows("id:command-center-empty")).toBe(false);
});

// ── The selection: Command owns the highlight; the palette keeps these rules (Enter runs the highlighted row) ──

const stage = (app: App) => app.keyboard.press(SELECTION_STAGE_DEV_KEY);
const ran = (app: App) => app.storage()[SELECTION_RAN_KEY];
const row = (name: string) => `id:command-center-result-dev-selection:${name}`;

/** The "Selection" source lists Beta and Gamma while it still loads; the Actions tab shows them first. */
async function openActionsWhileLoading(app: App) {
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await stage(app);
  await openPalette(app);
  await app.press("id:command-center-tab-actions");
  await app.waitFor(row("beta"));
}

test("selection: while results load it follows the top row, so a row that lands above takes it", async () => {
  using app = await open(ENTRY, WINDOW);
  await openActionsWhileLoading(app);
  await stage(app);
  await app.waitFor(row("alpha"));
  await app.keyboard.press("enter");
  await app.waitUntil(() => ran(app) === "Alpha");
});

test("selection: once loading ends it keeps the row, so a row that lands above leaves it", async () => {
  using app = await open(ENTRY, WINDOW);
  await openActionsWhileLoading(app);
  await stage(app);
  await app.waitFor(row("alpha"));
  await stage(app);
  await stage(app);
  await app.waitFor(row("zero"));
  await app.keyboard.press("enter");
  await app.waitUntil(() => ran(app) === "Alpha");
});

test("selection: a pointer over a row ends the follow", async () => {
  using app = await open(ENTRY, WINDOW);
  await openActionsWhileLoading(app);
  await app.hover(row("gamma"));
  await stage(app);
  await app.waitFor(row("alpha"));
  await app.keyboard.press("enter");
  await app.waitUntil(() => ran(app) === "Gamma");
});

test("selection: Up and Down do nothing while the Files tab loads, and the first file is selected when it arrives", async () => {
  // A manual clock: the file search's 100 ms debounce stays pending until the test moves the clock.
  using app = await open(ENTRY, { ...WINDOW, clock: {} });
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await openPalette(app);
  await app.waitFor("id:command-center-tab-files");
  await app.press("id:command-center-tab-files");
  await app.waitFor("id:command-center-file-row-src/app/main.tsx");
  // The previous list stays while the query's results load: Down would move to package.json, which "e" keeps.
  await app.type("id:command-center-input", "e");
  await app.keyboard.press("down");
  await app.waitUntil(() => !app.shows("id:command-center-file-row-src/app/main.tsx"));
  await app.keyboard.press("enter");
  const opened = () => [...String(app.storage()[STORAGE_KEYS.sidePanel] ?? "").matchAll(/"path":"([^"]+)"/g)].map((match) => match[1]);
  await app.waitUntil(() => opened().length > 0);
  expect(opened()).toEqual(["README.md"]);
});

test("Mark All as Read clears Ready to review", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_review");
  expect(app.accessibility("id:sidebar-session-row-ses_fx_review")?.label).toContain("Ready to review");
  await openPalette(app);
  await app.type("id:command-center-input", "mark all as read");
  await app.waitFor("id:command-center-result-session-attention:mark-all-read");
  // Like the other action rows, Mark All as Read carries a leading icon in the icon slot.
  expect(app.shows("id:command-center-action-icon-session-attention:mark-all-read")).toBe(true);
  await app.keyboard.press("enter");
  await app.waitUntil(() => !(app.accessibility("id:sidebar-session-row-ses_fx_review")?.label ?? "").includes("Ready to review"));
});

test("Mark All as Read that fails on a host says where and why, and Retry failed hosts finishes it", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_review");
  await app.host.send("dev.palette.fail-call", { call: "POST /api/session/ses_fx_review/view", message: "The host is busy (fixture)" });
  await openPalette(app);
  await app.type("id:command-center-input", "mark all as read");
  await app.waitFor("id:command-center-result-session-attention:mark-all-read");
  await app.keyboard.press("enter");
  await app.waitFor("id:mark-all-read-failure");
  // The toast counts what it cleared and names the host and its error; the refused session stays to review.
  const texts = app.texts();
  expect(texts).toContain("Marked 1 session as read. Could not finish on: studio (local)");
  expect(texts).toContain("The host is busy (fixture)");
  expect(app.accessibility("id:sidebar-session-row-ses_fx_review")?.label).toContain("Ready to review");
  // The host answers again: Retry failed hosts clears it.
  await app.host.send("dev.palette.fail-call", { call: "POST /api/session/ses_fx_review/view" });
  await app.press("id:mark-all-read-retry");
  await app.waitFor("id:mark-all-read-success");
  expect(app.shows("id:mark-all-read-failure")).toBe(false);
  await app.waitUntil(() => !(app.accessibility("id:sidebar-session-row-ses_fx_review")?.label ?? "").includes("Ready to review"));
});

test("the panel keeps its desktop geometry: 640 × 560, 48 pt from the top, centered", async () => {
  using app = await openIdlePalette();
  await app.waitFor("id:command-center-panel");
  // The panel styles are width 640, height 560, maxWidth 92 %, maxHeight 80 % under the overlay's
  // paddingTop spacing[12]; 80 % of 800 is 640, so the height stays 560.
  const panel = app.layout("id:command-center-panel");
  expect(Math.round(panel?.width ?? 0)).toBe(640);
  expect(Math.round(panel?.height ?? 0)).toBe(560);
  expect(Math.round(panel?.y ?? 0)).toBe(48);
  expect(Math.round(panel?.x ?? 0)).toBe((WINDOW.width - 640) / 2);
});

test("on a phone-width web page the Command Center is a bottom sheet, as on the native phones", async () => {
  using app = await open(ENTRY, { platform: "web", width: 390, height: 844 });
  await app.wait(50);
  await openPalette(app);
  await app.waitFor("id:command-center-input");
  // The panel's top. The sheet stands on the keyboard at its largest snap point while the palette field has focus,
  // so its top clears the top tenth; the panel it replaces started 48 pt (about 6 %) below the top.
  expect(app.layout("id:command-center-panel")!.y).toBeGreaterThan(844 * 0.1);
});

// Entry.tsx's SESSION_SCENARIO_KEY and UNSUPPORTED_OPENCODE.
const SESSION_SCENARIO_KEY = "@hoorse:dev/palette-session";
const UNSUPPORTED_OPENCODE = "OpenCode 1.0.0 is not supported. Update OpenCode.";
const REWIND = "id:command-center-result-session-rewind:rewind:latest";
const IDLE_PROMPT = "How do events flow from the API to the workers?";

async function rewindRowsFor(scenario: string): Promise<{ app: App; listed: boolean }> {
  const app = await open(ENTRY, { ...WINDOW, storage: { [SESSION_SCENARIO_KEY]: scenario } });
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor(`text:${IDLE_PROMPT}`);
  if (scenario === "unsupported") await app.waitFor(`text:${UNSUPPORTED_OPENCODE}`);
  if (scenario === "stopped") await app.waitFor("text:OpenCode service: unavailable.");
  await openPalette(app);
  await app.type("id:command-center-input", "rewind");
  await app.waitFor("id:command-center-results");
  await app.wait(300);
  return { app, listed: app.shows(REWIND) };
}

test("Rewind latest turn lists only while the session screen offers its rewind (none on an unsupported OpenCode or a stopped service)", async () => {
  // The session screen offers it: the rows list.
  const offered = await rewindRowsFor("session");
  await offered.app.waitFor(REWIND);
  offered.app.dispose();
  // The session reads but takes no writes (`actionsWritable`): openSessionRewind is undefined, no rows.
  const readOnly = await rewindRowsFor("unsupported");
  expect(readOnly.listed).toBe(false);
  readOnly.app.dispose();
  // The same with the OpenCode service stopped (`serviceAllowsWrites`).
  const stopped = await rewindRowsFor("stopped");
  expect(stopped.listed).toBe(false);
  stopped.app.dispose();
});
// Entry.tsx's PASTED_SCENARIO_KEY and PASTED_SESSION_ID.
const PASTED_SCENARIO_KEY = "@hoorse:dev/palette-pasted";
const PASTED = "ses_dc3a145dbffep3gixHZdhNevce";
const PASTED_ROW = `id:command-center-session-id-local:${PASTED}`;

test("a pasted session ID, mention or link lists the session on each host that has it; Enter opens it", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [PASTED_SCENARIO_KEY]: "1" } });
  await app.waitFor(`id:sidebar-session-row-${PASTED}`);
  await openPalette(app);
  for (const text of [PASTED, `@session:${PASTED}`, `opencode://session/${PASTED}`, `hoorse://h/local/s/${PASTED}`]) {
    await app.clear("id:command-center-input");
    await app.type("id:command-center-input", text);
    await app.waitFor(PASTED_ROW);
    // The reference lists only what it names: no folders, sessions or actions.
    expect(app.texts()).toContain("Session ID");
    expect(app.shows("id:command-center-session-local:ses_fx_idle")).toBe(false);
  }
  // The row names its host (Build box is offline, so it is skipped).
  const row = app.texts().join(" ");
  expect(row).toContain("Trace the pasted session");
  expect(row).toContain("studio");
  await app.keyboard.press("enter");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
  await app.waitUntil(() => app.accessibility(`id:sidebar-session-row-${PASTED}`)?.selected === true);
});

test("a pasted ID no connected host has, or a link to an unsaved host, says so; text around an ID is a search", async () => {
  using app = await openIdlePalette();
  await app.type("id:command-center-input", PASTED);
  await app.waitUntil(() => app.texts().includes("No session with this ID on studio."));
  expect(app.shows("id:command-center-empty")).toBe(false);
  await app.clear("id:command-center-input");
  await app.type("id:command-center-input", `hoorse://h/srv_gone/s/${PASTED}`);
  await app.waitUntil(() => app.texts().includes("This link's host isn't saved on this device."));
  await app.clear("id:command-center-input");
  await app.type("id:command-center-input", `open ${PASTED}`);
  await app.waitFor("id:command-center-empty");
  expect(app.texts()).not.toContain("Session ID");
});

test("the Command Center lists the session's Model, Thinking and Mode choices and switches them", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [SESSION_SCENARIO_KEY]: "session" } });
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("id:session-composer");
  await openPalette(app);
  await app.type("id:command-center-input", "opus");
  await app.waitFor("id:command-center-model-local:anthropic:claude-opus-5-5");
  await app.press("id:command-center-model-local:anthropic:claude-opus-5-5");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
  await app.waitFor("text:Claude Opus 5.5");

  await openPalette(app);
  await app.type("id:command-center-input", "thinking");
  await app.waitFor("id:command-center-thinking-local:ses_fx_idle:low");
  await app.waitFor("id:command-center-thinking-local:ses_fx_idle:max");
  await app.press("id:command-center-thinking-local:ses_fx_idle:low");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
  await app.waitFor("label:Select thinking option (Low)");

  await openPalette(app);
  await app.type("id:command-center-input", "mode");
  await app.waitFor("id:command-center-mode-local:ses_fx_idle:ask");
  await app.press("id:command-center-mode-local:ses_fx_idle:ask");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
  await app.waitFor("label:Select agent mode (Ask)");
});
test("Jump to earlier prompt lists in the Command Center for the open session and opens the picker", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [SESSION_SCENARIO_KEY]: "session" } });
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("id:session-composer");
  await openPalette(app);
  await app.type("id:command-center-input", "jump");
  await app.waitFor("id:command-center-result-prompt-jump:ses_fx_idle:jump");
  await app.press("id:command-center-result-prompt-jump:ses_fx_idle:jump");
  await app.waitUntil(() => !app.shows("id:command-center-input"));
  await app.waitFor("id:prompt-jump");
});


test("the launcher's Command Center changes the model that the New session form displays", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [SESSION_SCENARIO_KEY]: "launcher" } });
  await app.waitFor("id:sidebar-new-agent");
  await app.press("id:sidebar-new-agent");
  await app.waitFor("label:Select model (Claude Sonnet 5.5)");
  await openPalette(app);
  await app.type("id:command-center-input", "opus");
  const opus = "id:command-center-model-local:anthropic:claude-opus-5-5";
  await app.waitFor(opus);
  await app.press(opus);
  await app.waitFor("id:command-center-input", { state: "gone" });
  await app.waitFor("label:Select model (Claude Opus 5.5)");
});
