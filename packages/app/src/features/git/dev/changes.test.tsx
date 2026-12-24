// The Changes tab over the fixture Core: the composer pill opens it, the changed-files list (NSH
// List) shows Staged / Changes / Untracked, the diff viewer renders a file's patch (unified / split,
// wrap, hide whitespace, collapse), stage/unstage/discard (with confirmation) work through the
// daemon RPCs, a folder holding several repositories gets the repository switcher and the pill sums
// their totals, and the tab has its states (offline, not a repository, no Track C fallback).
//   nsh test src/features/git/dev/changes.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { alertShown, alertTexts, cancelAlerts, confirmAlerts } from "../../../testing/alerts";
import { FOLDERS } from "../../../core/fixtures";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const MAC = { platform: "macos" as const, width: 1440, height: 900 };
const PANEL_KEY = "@hoorse:app/side-panel";
/** A saved side panel left closed, so the column (wide, two-pane) presentation is the one used. */
const CLOSED_PANEL = JSON.stringify({ version: 1, width: 780, panels: { [`local\u0000${FOLDERS.aurora}\u0000ses_fx_idle`]: { tabs: [], activeTabId: "files", previewTabId: null, open: false } } });
const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const ALPHA = FOLDERS.aurora + "/alpha";

function has(app: App, selector: string): boolean {
  return app.count(selector) > 0;
}

async function openMac(): Promise<App> {
  const app = await open(ENTRY, { clock: {}, ...MAC, storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL } });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  await app.waitFor("id:composer-diff-stat-pill");
  return app;
}

async function openChanges(app: App): Promise<void> {
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
}

test("the composer diff pill is a button that opens the Changes tab with the file list and the diff", async () => {
  const app = await openMac();
  expect(app.accessibility("id:composer-diff-stat-pill")?.role).toBe("button");
  expect(app.accessibility("id:composer-diff-stat-pill")?.label).toContain("Changes");
  await openChanges(app);
  // Two changed files in the fixture default: one modified (src/dispatch/backoff.ts), one untracked (test/jitter.test.ts).
  expect(has(app, "id:git-group-unstaged")).toBe(true);
  expect(has(app, "id:git-group-untracked")).toBe(true);
  expect(has(app, "id:git-file-unstaged-src/dispatch/backoff.ts")).toBe(true);
  expect(has(app, "id:git-file-untracked-test/jitter.test.ts")).toBe(true);
  // The summary explains both parts of the pill: uncommitted changes and commits ahead of the base.
  await app.waitFor("id:git-summary");
  expect(has(app, "id:git-summary-uncommitted")).toBe(true);
  expect(has(app, "id:git-summary >> text:Uncommitted changes")).toBe(true);
  // No commits ahead: that row is hidden (a zero row says nothing); the name shows once.
  expect(has(app, "id:git-summary-ahead-row")).toBe(false);
  expect(has(app, "id:git-summary >> text:Commits ahead of main")).toBe(false);
  expect(has(app, "id:git-repo-single")).toBe(true);
  expect(has(app, "id:git-list-title")).toBe(false);
  // A wide column shows the list and the first file's diff side by side (split available).
  expect(has(app, "id:git-wide-layout")).toBe(true);
  await app.waitFor("id:git-diff-list");
  expect(has(app, "id:git-diff-split-view")).toBe(true);
  app.dispose();
});

test("stage, unstage and discard (with a confirmation dialog that can be cancelled)", async () => {
  const app = await openMac();
  await openChanges(app);
  // The first file is auto-selected on wide: its diff and its actions show.
  await app.waitFor("id:git-stage-file");
  expect(has(app, "id:git-discard-file")).toBe(true);
  // Stage backoff.ts: it moves from Changes to Staged.
  await app.press("id:git-stage-file");
  await app.waitFor("id:git-group-staged");
  expect(has(app, "id:git-file-staged-src/dispatch/backoff.ts")).toBe(true);
  await app.waitFor("id:git-unstage-file");
  // Unstage it again: back in Changes.
  await app.press("id:git-unstage-file");
  await app.waitUntil(() => !has(app, "id:git-group-staged"));
  expect(has(app, "id:git-file-unstaged-src/dispatch/backoff.ts")).toBe(true);
  // Discard the untracked file: the confirm dialog names it; Cancel keeps it.
  await app.press("id:git-file-untracked-test/jitter.test.ts");
  await app.waitFor("id:git-discard-file");
  cancelAlerts(app);
  await app.press("id:git-discard-file");
  await alertShown(app);
  expect(alertTexts(app).some((text) => text.includes("Discard changes to test/jitter.test.ts"))).toBe(true);
  expect(has(app, "id:git-file-untracked-test/jitter.test.ts")).toBe(true);
  // Confirm: the file is removed from the list.
  confirmAlerts(app);
  await app.press("id:git-discard-file");
  await alertShown(app);
  await app.waitUntil(() => !has(app, "id:git-file-untracked-test/jitter.test.ts"));
  expect(has(app, "id:git-group-untracked")).toBe(false);
  app.dispose();
});

test("diff controls: unified/split, wrap, hide whitespace, collapse and expand", async () => {
  const app = await openMac();
  await openChanges(app);
  await app.waitFor("id:git-diff-list");
  // Wide: the diff defaults to split (side by side).
  expect(app.shows("id:git-diff-split-view")).toBe(true);
  // Unified: one column; the split view is gone.
  await app.press("id:git-diff-unified");
  await app.waitFor("id:git-diff-unified-view");
  expect(has(app, "id:git-diff-split-view")).toBe(false);
  // Wrap, hide whitespace and collapse toggle without losing the file.
  await app.press("id:git-diff-wrap");
  await app.press("id:git-diff-hide-whitespace");
  await app.press("id:git-diff-collapse");
  await app.waitFor("id:git-diff-collapsed");
  await app.press("id:git-diff-collapse");
  await app.waitFor("id:git-diff-list");
  // Back to split.
  await app.press("id:git-diff-split");
  await app.waitFor("id:git-diff-split-view");
  app.dispose();
});

/** Two long files, the first one open and scrolled down; answers the diff lines on screen. */
async function openScrolledDiff(app: App): Promise<() => string[]> {
  const long = (name: string) => `@@ -0,0 +1,300 @@\n${Array.from({ length: 300 }, (_, i) => `+${name} line ${i}`).join("\n")}`;
  await openChanges(app);
  await app.host.send("git.edit", {
    directory: FOLDERS.aurora,
    files: [
      { file: "a.txt", status: "modified", patch: long("alpha") },
      { file: "b.txt", status: "modified", patch: long("beta") },
    ],
  });
  await app.waitFor("id:git-file-unstaged-a.txt");
  await app.press("id:git-file-unstaged-a.txt");
  const diff = () => app.texts().filter((text) => /^(alpha|beta) line \d+$/.test(text));
  await app.waitUntil(() => diff().includes("alpha line 0"));
  await app.wheel("id:git-diff-list", { y: 2000 });
  await app.waitUntil(() => diff().length > 0 && !diff().includes("alpha line 0"));
  return diff;
}

test("picking another file never shows the previous file's diff under its name, and starts at the top", async () => {
  using app = await openMac();
  const diff = await openScrolledDiff(app);
  await app.host.send("git.hold-file-diffs");
  await app.press("id:git-file-unstaged-b.txt");
  await app.waitUntil(() => app.texts("id:git-diff-path")[0] === "b.txt");
  expect(diff()).toEqual([]);
  expect(app.shows("id:git-diff-loading")).toBe(true);
  await app.host.send("git.release-file-diffs");
  await app.waitUntil(() => diff().some((line) => line.startsWith("beta")));
  expect(diff()).toContain("beta line 0");
});

test("another file's diff that arrives at once starts at the top too", async () => {
  using app = await openMac();
  const diff = await openScrolledDiff(app);
  await app.press("id:git-file-unstaged-b.txt");
  await app.waitUntil(() => diff().some((line) => line.startsWith("beta")));
  expect(diff()).toContain("beta line 0");
});

test("a refresh of the open file keeps its diff on screen and its scroll position", async () => {
  using app = await openMac();
  const diff = await openScrolledDiff(app);
  const before = diff();
  await app.host.send("git.hold-file-diffs");
  await app.press("id:git-refresh");
  await app.wait(300);
  expect(app.shows("id:git-diff-loading")).toBe(false);
  expect(diff()).toEqual(before);
  await app.host.send("git.release-file-diffs");
  await app.wait(300);
  expect(app.shows("id:git-diff-loading")).toBe(false);
  expect(diff()).toEqual(before);
});

test("diff controls: the unified choice survives a resize that keeps the layout wide", async () => {
  const app = await openMac();
  await openChanges(app);
  await app.waitFor("id:git-diff-list");
  await app.press("id:git-diff-unified");
  await app.waitFor("id:git-diff-unified-view");
  await app.setViewport(MAC.width + 160, MAC.height);
  await app.waitFor("id:git-wide-layout");
  expect(has(app, "id:git-diff-split-view")).toBe(false);
  expect(has(app, "id:git-diff-unified-view")).toBe(true);
  app.dispose();
});

test("a folder of nested repositories: the pill sums them, the switcher lists them and picks by changes", async () => {
  const app = await openMac();
  await app.host.send("git.nested");
  // The parent folder is not a repository: the pill sums the repositories' uncommitted lines, alpha +3
  // and beta +1 (commits ahead are read only by the open Changes tab).
  await app.waitFor("text:+4");
  await openChanges(app);
  // More than one repository: the repo switcher (UI Select) shows alpha, the first with changes.
  await app.waitFor("id:git-repo-switcher");
  expect(has(app, "id:git-repo-single")).toBe(false);
  expect(app.texts()).toContain("Uncommitted changes");
  await app.waitFor("text:Commits ahead of main");
  // alpha's one commit ahead (+1 −0) is part of the summary; the pill above showed +4 = +3 (alpha)
  // +1 (beta) uncommitted: the pill is the sum of the repositories' "Uncommitted changes" parts.
  expect(has(app, "id:git-summary-ahead")).toBe(true);
  expect(app.texts()).toContain("1 commit");
  // Switch to beta: its one changed file shows and the commits-ahead part drops to 0.
  await app.press("id:git-repo-switcher");
  await app.waitFor("id:git-repo-option-beta");
  await app.press("id:git-repo-option-beta");
  await app.waitFor("id:git-file-unstaged-b.txt");
  await app.waitUntil(() => !has(app, "id:git-summary-ahead-row"));
  // The gamma submodule is listed in the switcher too.
  await app.press("id:git-repo-switcher");
  await app.waitFor("id:git-repo-option-gamma");
  expect(app.texts().some((text) => text.includes("submodule"))).toBe(true);
  app.dispose();
});

test("opening a repository explicitly selects it; not a repository and offline states; no Track C fallback", async () => {
  const app = await openMac();
  await app.host.send("git.nested");
  await app.waitFor("id:composer-diff-stat-pill");
  await app.host.send("git.open-repository", { repoRoot: FOLDERS.aurora + "/beta" });
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-unstaged-b.txt");
  expect(has(app, "id:git-repo-switcher")).toBe(true);
  // Offline: the tab says so instead of showing stale files; back online it reads again.
  await app.host.send("git.link", { status: "offline" });
  // While offline the tab says so (the saved repo list stays so nothing blanks on a blip; the diff
  // and the list both read again when the host is back).
  await app.waitFor("id:git-diff-offline");
  await app.host.send("git.link", { status: "online" });
  await app.waitFor("id:git-diff-list");
  await app.waitFor("id:git-file-list");
  // Track C's real components are mounted through the contract slots (no fallback list is shown).
  await app.waitFor("id:git-commit-box");
  expect(has(app, "id:git-branch-button")).toBe(true);
  expect(has(app, "id:git-sync-actions")).toBe(true);
  expect(has(app, "id:git-history-section")).toBe(true);
  expect(has(app, "id:git-commits-fallback")).toBe(false);
  app.dispose();
});

test("without Track C's components the tab falls back to its own commits-ahead list", async () => {
  const app = await openMac();
  await app.host.send("git.nested");
  await app.waitFor("id:composer-diff-stat-pill");
  await app.host.send("git.no-track-c");
  await app.host.send("git.open-changes");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  // The fallback lists alpha's commit (from the same git.commits read the summary uses).
  await app.waitFor("id:git-commits-fallback");
  await app.waitFor("id:git-commit-row-a1b2c3d");
  expect(has(app, "id:git-history-section")).toBe(false);
  expect(has(app, "id:git-commit-box")).toBe(false);
  app.dispose();
});

test("a folder that is not a repository shows the not-a-repository state", async () => {
  const app = await openMac();
  await openChanges(app);
  await app.waitFor("id:git-file-list");
  // The folder stops being a repository (as if its .git went away) and the tab re-reads.
  await app.host.send("git.no-repo", { directory: FOLDERS.aurora });
  await app.waitFor("id:git-not-repo");
  expect(app.texts().some((text) => text.includes("Not a Git repository"))).toBe(true);
  app.dispose();
});

test("phone: the sheet lists the files, a tap drills into the diff with a Back button, and the toolbar is touch-sized", async () => {
  const app = await open(ENTRY, { clock: {}, ...PHONE, storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  // Compact: no list rail beside a diff; tapping a file drills into the diff pane.
  expect(has(app, "id:git-wide-layout")).toBe(false);
  expect(has(app, "id:git-drill-back")).toBe(false);
  await app.press("id:git-file-unstaged-src/dispatch/backoff.ts");
  await app.waitFor("id:git-diff-list");
  // Compact diff: unified only (no Split), the path only in the back row.
  expect(has(app, "id:git-diff-mode")).toBe(false);
  expect(has(app, "id:git-diff-split")).toBe(false);
  expect(has(app, "id:git-diff-unified-view")).toBe(true);
  expect(has(app, "id:git-diff-split-view")).toBe(false);
  expect(has(app, "id:git-diff-path")).toBe(false);
  await app.waitFor("id:git-drill-back");
  expect(has(app, "id:git-drill-header")).toBe(true);
  expect(has(app, "id:git-file-list")).toBe(false);
  // The Back button is a touch target (44 pt).
  const back = app.layout("id:git-drill-back")!;
  expect(back.width).toBe(44);
  expect(back.height).toBe(44);
  await app.press("id:git-drill-back");
  await app.waitFor("id:git-file-list");
  expect(has(app, "id:git-diff-list")).toBe(false);
  app.dispose();
});

test("stage all / unstage all act on the section's files; tree toggle groups by folder and expands", async () => {
  const app = await openMac();
  await openChanges(app);
  await app.waitFor("id:git-file-list");
  // Stage all in Changes (one file): it moves to Staged; Unstage all brings it back.
  await app.press("id:git-stage-all-unstaged");
  await app.waitFor("id:git-group-staged");
  expect(has(app, "id:git-file-staged-src/dispatch/backoff.ts")).toBe(true);
  expect(has(app, "id:git-group-unstaged")).toBe(false);
  // The untracked file stays where it was: only the section's files are staged.
  expect(has(app, "id:git-file-untracked-test/jitter.test.ts")).toBe(true);
  await app.press("id:git-unstage-all-staged");
  await app.waitUntil(() => !has(app, "id:git-group-staged"));
  expect(has(app, "id:git-file-unstaged-src/dispatch/backoff.ts")).toBe(true);
  // Tree presentation: folders collapsed first (src, test), expanding one shows its file.
  await app.press("id:git-list-tree-toggle");
  await app.waitFor("id:git-dir-unstaged-src");
  expect(has(app, "id:git-dir-untracked-test")).toBe(true);
  expect(has(app, "id:git-file-unstaged-src/dispatch/backoff.ts")).toBe(false);
  await app.press("id:git-dir-unstaged-src");
  await app.waitFor("id:git-dir-unstaged-src/dispatch");
  await app.press("id:git-dir-unstaged-src/dispatch");
  await app.waitFor("id:git-file-unstaged-src/dispatch/backoff.ts");
  // Collapsing the parent hides the file again.
  await app.press("id:git-dir-unstaged-src");
  await app.waitUntil(() => !has(app, "id:git-file-unstaged-src/dispatch/backoff.ts"));
  // Back to the flat grouped list.
  await app.press("id:git-list-tree-toggle");
  await app.waitFor("id:git-file-unstaged-src/dispatch/backoff.ts");
  app.dispose();
});

test("diff states: binary, too large, no lines, clean tree and a diff error that can be retried", async () => {
  const app = await openMac();
  await openChanges(app);
  await app.waitFor("id:git-diff-list");
  // Edit the repository: a binary file, a file over the cap and an empty-diff file; emit filesystem.changed.
  await app.host.send("git.edit", {
    directory: FOLDERS.aurora,
    files: [
      { file: "assets/logo.png", status: "modified", patch: "", binary: true },
      { file: "big.txt", status: "modified", patch: "@@ -1,1 +1,2 @@\n a\n+b", tooLarge: true },
      { file: "same.txt", status: "modified", patch: "" },
    ],
  });
  await app.waitFor("id:git-file-unstaged-assets/logo.png");
  await app.press("id:git-file-unstaged-assets/logo.png");
  await app.waitFor("id:git-diff-binary");
  await app.press("id:git-file-unstaged-big.txt");
  await app.waitFor("id:git-diff-too-large");
  await app.press("id:git-file-unstaged-same.txt");
  await app.waitFor("id:git-diff-no-lines");
  // A refused diff read shows the error and Retry reads again.
  await app.press("id:git-file-unstaged-big.txt");
  await app.waitFor("id:git-diff-too-large");
  await app.host.send("git.fail", { key: "diff", message: "Could not read the diff: permission denied." });
  await app.press("id:git-refresh");
  await app.waitFor("id:git-diff-error");
  expect(app.texts().some((text) => text.includes("permission denied"))).toBe(true);
  await app.host.send("git.fail", { key: "diff", message: null });
  await app.press("id:git-diff-error-retry");
  await app.waitFor("id:git-diff-too-large");
  // A clean repository: the empty state, no selected diff.
  await app.host.send("git.edit", { directory: FOLDERS.aurora, files: [] });
  await app.waitFor("id:git-clean-tree");
  expect(has(app, "id:git-diff-none")).toBe(true);
  expect(has(app, "id:git-diff-list")).toBe(false);
  app.dispose();
});

test("repository errors and status errors show Retry; Refresh asks discovery to scan again; truncation is named", async () => {
  const app = await openMac();
  // Discovery fails: the tab says so and Retry reads again once the host answers.
  await app.host.send("git.fail", { key: "repos", message: "Folder not found." });
  await app.host.send("git.open-changes");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-repos-error");
  expect(app.texts().some((text) => text.includes("Folder not found."))).toBe(true);
  expect(has(app, "id:git-file-list")).toBe(false);
  await app.host.send("git.fail", { key: "repos", message: null });
  await app.press("id:git-repos-retry");
  await app.waitFor("id:git-file-list");
  // Truncated discovery shows the banner; the toolbar's Refresh calls git.repos with refresh: true.
  await app.host.send("git.truncated", { value: true });
  await app.host.send("git.emit", { directory: FOLDERS.aurora });
  await app.press("id:git-refresh");
  await app.waitFor("id:git-repos-truncated");
  await app.host.send("git.stats");
  await app.waitUntil(() => {
    const raw = app.storage()["@hoorse:git-dev/stats"];
    if (!raw) return false;
    const stats = JSON.parse(raw) as { repos: { refresh: boolean }[] };
    return stats.repos.some((call) => call.refresh);
  });
  // The status read fails: the repository's list pane shows the error and its Retry re-reads it.
  await app.host.send("git.fail", { key: "status", message: "Not a Git repository." });
  await app.press("id:git-refresh");
  await app.waitFor("id:git-status-error");
  await app.host.send("git.fail", { key: "status", message: null });
  await app.press("id:git-status-retry");
  await app.waitFor("id:git-file-list");
  app.dispose();
});

test("hide whitespace refetches with ignoreWhitespace; diff Refresh reads again", async () => {
  const app = await openMac();
  await openChanges(app);
  await app.waitFor("id:git-diff-list");
  await app.host.send("git.stats");
  await app.waitUntil(() => Boolean(app.storage()["@hoorse:git-dev/stats"]));
  const diffCalls = () => (JSON.parse(app.storage()["@hoorse:git-dev/stats"] ?? "{}") as { diff?: { ignoreWhitespace: boolean }[] }).diff ?? [];
  const before = diffCalls().length;
  await app.press("id:git-diff-hide-whitespace");
  await app.waitUntil(() => {
    return app.storage()["@hoorse:git-dev/stats"] !== undefined;
  });
  // Ask for fresh stats after the refetch settles.
  await app.wait(150);
  await app.host.send("git.stats");
  await app.waitUntil(() => diffCalls().some((call) => call.ignoreWhitespace));
  expect(diffCalls()[0]?.ignoreWhitespace).toBe(false);
  const afterHide = diffCalls().length;
  await app.press("id:git-refresh");
  await app.host.send("git.stats");
  await app.waitUntil(() => {
    try { return diffCalls().length > afterHide; } catch { return false; }
  });
  app.dispose();
});

test("the pill lands on the only repository with uncommitted changes; Track C's history opens a commit diff and Back returns", async () => {
  const app = await openMac();
  await app.host.send("git.nested");
  await app.waitFor("text:+4");
  // Beta becomes clean: only alpha has uncommitted changes now (the pill follows after the writes settle),
  // so the pill opens the tab on alpha.
  await app.host.send("git.edit", { directory: FOLDERS.aurora + "/beta", files: [] });
  await app.waitFor("text:+3", { timeout: 8000 });
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-unstaged-a.txt");
  expect(has(app, "id:git-repo-switcher")).toBe(true);
  // Opening a commit from Track C's history shows its commit diff; Back goes to the changes body.
  await app.waitFor("id:git-history-section");
  await app.waitFor("id:git-commit-row-a1b2c3d");
  await app.press("id:git-commit-row-a1b2c3d");
  await app.waitFor("id:git-commit-diff");
  await app.waitFor("id:git-commit-file-a.txt");
  expect(has(app, "id:git-file-list")).toBe(false);
  await app.press("id:git-commit-diff-back");
  await app.waitFor("id:git-file-list");
  expect(has(app, "id:git-commit-diff")).toBe(false);
  app.dispose();
});

test("phone: stage/unstage actions are touch-sized buttons inside the drill-in; files rows are 44 pt", async () => {
  const app = await open(ENTRY, { clock: {}, ...PHONE, storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  const row = app.layout("id:git-file-unstaged-src/dispatch/backoff.ts")!;
  expect(row.height).toBeGreaterThanOrEqual(43.5);
  await app.press("id:git-file-unstaged-src/dispatch/backoff.ts");
  await app.waitFor("id:git-diff-list");
  // The action buttons are md-sized (44 pt) on touch.
  const stage = app.layout("id:git-stage-file")!;
  expect(stage.height).toBeGreaterThanOrEqual(43.5);
  await app.press("id:git-stage-file");
  await app.waitFor("id:git-unstage-file");
  await app.press("id:git-unstage-file");
  await app.waitFor("id:git-stage-file");
  // Back to the list: the file is in Changes again.
  await app.press("id:git-drill-back");
  await app.waitFor("id:git-file-unstaged-src/dispatch/backoff.ts");
  app.dispose();
});

test("Stage all leaves a conflicted file for you to stage once it is resolved", async () => {
  const app = await openMac();
  await app.host.send("git.repo", {
    directory: FOLDERS.aurora,
    patch: { conflicted: ["src/dispatch/backoff.ts"] },
  });
  await openChanges(app);
  await app.waitFor("id:git-group-unstaged");
  // The untracked group stages normally; the Changes group holds only the conflicted file.
  expect(app.enabled("id:git-stage-all-unstaged")).toBe(false);
  expect(app.enabled("id:git-stage-all-untracked")).toBe(true);
  app.dispose();
});

test("Discard under Changes keeps the staged edits of the same file; under Staged it goes back to HEAD", async () => {
  const app = await openMac();
  await app.host.send("git.repo", {
    directory: FOLDERS.aurora,
    patch: { staged: ["src/dispatch/backoff.ts"], editedSinceStaged: ["src/dispatch/backoff.ts"] },
  });
  await openChanges(app);
  confirmAlerts(app);
  await app.press("id:git-file-unstaged-src/dispatch/backoff.ts");
  await app.waitFor("id:git-discard-file");
  await app.press("id:git-discard-file");
  await alertShown(app);
  await app.waitUntil(() => !has(app, "id:git-file-unstaged-src/dispatch/backoff.ts"));
  expect(has(app, "id:git-file-staged-src/dispatch/backoff.ts")).toBe(true);
  expect(has(app, "id:git-action-error")).toBe(false);
  await app.press("id:git-file-staged-src/dispatch/backoff.ts");
  await app.waitFor("id:git-discard-file");
  await app.press("id:git-discard-file");
  await alertShown(app);
  await app.waitUntil(() => !has(app, "id:git-file-staged-src/dispatch/backoff.ts"));
  expect(has(app, "id:git-action-error")).toBe(false);
  app.dispose();
});

test("discarding a staged new file says it is removed from disk, and removes it", async () => {
  const app = await openMac();
  await app.host.send("git.repo", {
    directory: FOLDERS.aurora,
    patch: { staged: ["test/jitter.test.ts"], untracked: [] },
  });
  await openChanges(app);
  confirmAlerts(app);
  await app.press("id:git-file-staged-test/jitter.test.ts");
  await app.waitFor("id:git-discard-file");
  await app.press("id:git-discard-file");
  await alertShown(app);
  expect(alertTexts(app)).toContain(
    "Discard changes to test/jitter.test.ts? This new file will be removed from disk. This cannot be undone.",
  );
  await app.waitUntil(() => !has(app, "id:git-file-staged-test/jitter.test.ts"));
  await app.waitFor("text:Removed test/jitter.test.ts");
  app.dispose();
});

test("a staged rename is read and unstaged with both its paths, and its header says old → new", async () => {
  const app = await openMac();
  await openChanges(app);
  await app.host.send("git.renamed");
  const row = "id:git-file-staged-src/dispatch/backoff.ts";
  const unstaged = () => app.storage()["@hoorse:git-dev/unstaged"];
  const both = JSON.stringify(["src/dispatch/backoff.ts", "src/dispatch/delay.ts"]);
  await app.waitFor(row);
  await app.press(row);
  await app.waitUntil(() => app.accessibility("id:git-diff-path")?.name === "src/dispatch/delay.ts → src/dispatch/backoff.ts");
  // Asked with the old path too, the diff is the rename's edit: the line it replaced is in it.
  await app.waitUntil(() => app.texts().join("").includes("return Math.min(30_000, 2 ** attempt * 100);"));
  await app.press("id:git-unstage-file");
  await app.waitUntil(() => unstaged() === both);
  await app.host.send("git.renamed");
  await app.waitFor("id:git-unstage-all-staged");
  await app.press("id:git-unstage-all-staged");
  await app.waitUntil(() => unstaged() === both);
  app.dispose();
});

test("a status cut short lists what it has under a notice, and the actions keep working", async () => {
  const app = await openMac();
  await openChanges(app);
  await app.host.send("git.many-files", { count: 3, answer: { truncated: true } });
  const notice = "id:git-files-truncated";
  await app.waitFor(`${notice} >> text:Showing the first 3 changed files; there are more.`);
  const row = "id:git-file-untracked-node_modules/left-pad/dist/module-00000.js";
  await app.press(row);
  await app.waitFor("id:git-stage-file");
  await app.press("id:git-stage-file");
  await app.waitFor("id:git-group-staged");
  app.dispose();
});
