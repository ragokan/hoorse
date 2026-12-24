// The fixed Git tab in the side panel: always present after Files, not closable, focused by the
// composer's changes pill without a duplicate, showing its empty state outside a repository, and
// costing no git reads while it is not the selected tab.
//   nsh test src/features/git/dev/git-tab.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { FOLDERS } from "../../../core/fixtures";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const PANEL_KEY = "@hoorse:app/side-panel";
const CLOSED_PANEL = JSON.stringify({ version: 1, width: 780, panels: { [`local\u0000${FOLDERS.aurora}\u0000ses_fx_idle`]: { tabs: [], activeTabId: "files", previewTabId: null, open: false } } });
const MAC = { platform: "macos" as const, width: 1440, height: 900 };
const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const START = 1_800_000_000_000;

interface Reads {
  seq: number;
  counts: { repos: number; status: number; commits: number };
}
let lastSeq = 0;

async function reads(app: App): Promise<Reads> {
  await app.host.send("git.reads");
  await app.waitUntil(() => {
    const raw = app.storage()["@hoorse:git-dev/reads"];
    return raw !== undefined && (JSON.parse(raw) as Reads).seq > lastSeq;
  });
  const value = JSON.parse(app.storage()["@hoorse:git-dev/reads"]!) as Reads;
  lastSeq = value.seq;
  return value;
}

async function openSession(extra: { clock?: { time: number } } = {}): Promise<App> {
  lastSeq = 0;
  const app = await open(ENTRY, {
    ...MAC,
    ...extra,
    storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL },
  });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  await app.waitFor("id:composer-diff-stat-pill");
  return app;
}

async function openPanelOnFiles(app: App): Promise<void> {
  await app.keyboard.press("mod+l");
  await app.waitFor("id:side-panel");
  await app.waitFor("id:side-panel-tab-git");
  await app.waitFor("id:file-explorer-pane");
}

test("the tab row shows Files, Git and + in that order; Git is fixed with no close control", async () => {
  using app = await openSession();
  await openPanelOnFiles(app);
  expect(app.shows("role:tab[Files]")).toBe(true);
  expect(app.shows("role:tab[Git]")).toBe(true);
  expect(app.shows("role:tab[Changes]")).toBe(false);
  const files = app.layout("id:side-panel-tab-files")!;
  const git = app.layout("id:side-panel-tab-git")!;
  const plus = app.layout("id:side-panel-new-tab")!;
  expect(files.x).toBeLessThan(git.x);
  expect(git.x).toBeLessThan(plus.x);
  expect(app.shows("id:side-panel-tab-git-icon")).toBe(true);
  expect(app.accessibility("id:side-panel-tab-files")?.selected).toBe(true);
  expect(app.accessibility("id:side-panel-tab-git")?.selected).toBe(false);
  // Fixed like Files: no close cross on any layout.
  expect(app.count("id:side-panel-tab-git-close")).toBe(0);
  expect(app.count("id:side-panel-tab-files-close")).toBe(0);
  expect(app.shows("label:Close Git")).toBe(false);
});

test("phone: the side sheet shows Files, Git and + in that order, with Git selected from the pill", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  // The launch cover fades out over the composer; a press before it is gone lands on the cover.
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  await app.waitFor("id:side-panel-sheet-header");
  expect(app.shows("role:tab[Files]")).toBe(true);
  expect(app.shows("role:tab[Git]")).toBe(true);
  const files = app.layout("id:side-panel-tab-files")!;
  const git = app.layout("id:side-panel-tab-git")!;
  const plus = app.layout("id:side-panel-new-tab")!;
  expect(files.x).toBeLessThan(git.x);
  expect(git.x).toBeLessThan(plus.x);
  expect(app.accessibility("id:side-panel-tab-git")?.selected).toBe(true);
  expect(app.count("id:side-panel-tab-git-close")).toBe(0);
  expect(app.texts()).toContain("Git");
  // The tab row names the panel: the sheet has no title row of its own, so "Git" reads once, and the row (the
  // sheet's header) is a tab tall with the close X in it.
  expect(app.texts().filter((text) => text === "Git").length).toBe(1);
  const header = app.layout("id:side-panel-sheet-header")!;
  expect(header.height).toBeLessThanOrEqual(40);
  const close = app.layout("id:side-panel-sheet-close")!;
  expect(close.width).toBe(28);
  expect(close.y).toBeGreaterThanOrEqual(header.y);
  expect(close.y + close.height).toBeLessThanOrEqual(header.y + header.height);
});

test("phone: the Git tab in the sheet is compact: a 32 pt toolbar, the 44 pt primary Commit, secondary buttons at 32 on one row", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:git-file-list");
  await app.waitFor("id:git-commit-box");
  const box = (id: string) => app.layout("id:" + id)!;
  // The toolbar's buttons are 32 pt boxes (the press area stays 44); the bar is 40 tall.
  expect(box("git-refresh").width).toBe(32);
  expect(box("git-refresh").height).toBe(32);
  expect(box("git-toolbar").height).toBeLessThanOrEqual(41);
  // The primary keeps its 44 pt; the two secondary actions share a row at the compact height.
  expect(box("git-commit-submit").height).toBe(44);
  expect(box("git-commit-stage-all").height).toBe(32);
  expect(box("git-commit-push").height).toBe(32);
  expect(box("git-commit-stage-all").y).toBe(box("git-commit-push").y);
  // The message field starts at two lines and grows with its text.
  expect(box("git-commit-message").height).toBeLessThan(80);
});

test("phone: a clean working tree is one line in the sheet, with the commit box right under it", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.host.send("git.edit", { directory: FOLDERS.aurora, files: [] });
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:git-clean-tree");
  expect(app.shows("text:This repository's working tree is clean.")).toBe(false);
  const clean = app.layout("id:git-clean-tree")!;
  expect(clean.height).toBeLessThanOrEqual(48);
  const commit = app.layout("id:git-commit-box")!;
  expect(commit.y - (clean.y + clean.height)).toBeLessThanOrEqual(1);
});

test("the composer changes pill focuses the fixed Git tab instead of opening a duplicate", async () => {
  using app = await openSession();
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  await app.waitUntil(() => app.accessibility("id:side-panel-tab-git")?.selected === true);
  expect(app.count("role:tab[Git]")).toBe(1);
  expect(app.shows("role:tab[Changes]")).toBe(false);
  // Back to Files, then the pill again: still the one fixed Git tab, focused.
  await app.press("id:side-panel-tab-files");
  await app.waitFor("id:file-explorer-pane");
  await app.press("id:composer-diff-stat-pill");
  await app.waitUntil(() => app.accessibility("id:side-panel-tab-git")?.selected === true);
  expect(app.count("role:tab[Git]")).toBe(1);
  expect(app.shows("role:tab[Changes]")).toBe(false);
});

test("a folder that is not a repository keeps the Git tab and shows its empty state", async () => {
  using app = await openSession();
  await app.host.send("git.no-repo", { directory: FOLDERS.aurora });
  await app.keyboard.press("mod+l");
  await app.waitFor("id:side-panel-tab-git");
  await app.press("id:side-panel-tab-git");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-not-repo");
  expect(app.texts().some((text) => text.includes("Not a Git repository"))).toBe(true);
  expect(app.accessibility("id:side-panel-tab-git")?.selected).toBe(true);
  expect(app.shows("role:tab[Git]")).toBe(true);
});

test("an unselected Git tab triggers no git reads, and a hidden one stops reading", async () => {
  using app = await openSession({ clock: { time: START } });
  // Let the composer pill's initial discovery settle, then start a clean read window.
  await app.clock!.runFor(15_000);
  await app.host.send("git.reads-reset");
  await openPanelOnFiles(app);
  expect(app.shows("id:changes-tab")).toBe(false);
  await app.host.send("git.write", { count: 10 });
  await app.clock!.runFor(7_000);
  const unselected = await reads(app);
  expect(unselected.counts).toEqual({ repos: 0, status: 0, commits: 0, diff: 0 });
  // Selecting the tab is what reads its repository, status and commits.
  await app.press("id:side-panel-tab-git");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  await app.clock!.runFor(1_000);
  let selected = await reads(app);
  for (let attempt = 0; attempt < 30 && selected.counts.commits === 0; attempt += 1) {
    await app.wait(100);
    selected = await reads(app);
  }
  expect(selected.counts.repos).toBeGreaterThan(0);
  expect(selected.counts.status).toBeGreaterThan(0);
  expect(selected.counts.commits).toBeGreaterThan(0);
  // Leaving it for Files hides the retained tab; it stops reading until selected again.
  await app.press("id:side-panel-tab-files");
  await app.waitFor("id:file-explorer-pane");
  await app.clock!.runFor(7_000);
  await app.host.send("git.reads-reset");
  await app.host.send("git.write", { count: 10 });
  await app.clock!.runFor(7_000);
  const hidden = await reads(app);
  expect(hidden.counts).toEqual({ repos: 0, status: 0, commits: 0, diff: 0 });
});

test("phone: a commit's toast shows in the sheet, which covers the shell's", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:git-commit-box");
  await app.type("id:git-commit-message", "Tune the backoff cap");
  await app.waitUntil(() => app.enabled("id:git-commit-stage-all"));
  await app.press("id:git-commit-stage-all");
  await app.waitFor("id:side-panel-sheet >> id:git-commit-toast");
});
