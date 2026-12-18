// Mac frames of the Changes tab at 1440 pt with the side panel open: the file list with the split diff, unified, the tree, and a folder of nested repositories with its switcher.
//   nsh test --target macos src/features/git/dev/changes.screens.test.tsx   (frames in artifacts/git-changes/)
// Headless runs draw nothing: there the test only walks the screens.
import { type App, expect, open, test } from "nsh/test";
import { FOLDERS } from "../../../core/fixtures";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const PANEL_KEY = "@hoorse:app/side-panel";
const CLOSED_PANEL = JSON.stringify({ version: 1, width: 780, panels: { [`local\u0000${FOLDERS.aurora}\u0000ses_fx_idle`]: { tabs: [], activeTabId: "files", previewTabId: null, open: false } } });

async function shot(app: App, name: string): Promise<void> {
  await app.wait(500);
  try {
    await app.screenshot(`artifacts/git-changes/${name}.png`);
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
  }
}

const MAC = { platform: "macos" as const, width: 1440, height: 900, colorScheme: "dark" as const };

test("the usual Mac layout, sidebar open: the Changes tab in the side panel shows a diff", async () => {
  using app = await open(ENTRY, { ...MAC, storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL } });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await shot(app, "changes-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  // The chat keeps 400 pt beside the panel: on a window the display caps, the panel is narrower than
  // two panes and the tab drills into a file's diff (a display of 1440 pt and up shows two panes).
  if (!app.shows("id:git-wide-layout")) await app.press("id:git-file-unstaged-src/dispatch/backoff.ts");
  await app.waitFor("id:git-diff-list");
  await shot(app, "changes-sidebar-open");
});

test("the Changes tab with the sidebar hidden: file list, split diff, unified, tree, nested repositories", async () => {
  using app = await open(ENTRY, { ...MAC, storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL } });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("id:composer-diff-stat-pill");
  // A Mac window caps at the display: hide the sidebar first so the panel opens at the 720 pt a
  // two-pane Changes tab needs.
  await app.press("id:menu-button");
  await app.wait(400);
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-wide-layout");
  await app.waitFor("id:git-diff-split-view");
  await shot(app, "changes-wide-split");
  await app.press("id:git-diff-unified");
  await app.waitFor("id:git-diff-unified-view");
  await shot(app, "changes-wide-unified");
  await app.press("id:git-diff-split");
  await app.press("id:git-list-tree-toggle");
  await app.waitFor("id:git-dir-unstaged-src");
  await shot(app, "changes-wide-tree");
  await app.press("id:git-list-tree-toggle");
  // Nested repositories: the switcher and the summed pill (alpha + beta uncommitted, alpha's commit ahead).
  await app.host.send("git.nested");
  await app.waitFor("id:git-repo-switcher");
  await app.waitFor("id:git-summary-ahead-row");
  await shot(app, "changes-wide-nested");
  await app.press("id:git-repo-switcher");
  await app.waitFor("id:git-repo-option-beta");
  await shot(app, "changes-wide-switcher");
  await app.press("id:git-repo-option-beta");
  await app.waitFor("id:git-file-unstaged-b.txt");
  await shot(app, "changes-wide-beta");
  expect(app.shows("id:git-diff-list")).toBe(true);
});
