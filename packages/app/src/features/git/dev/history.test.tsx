// Headless tests of the history section and the commit diff (history.tsx, commit-diff.tsx) over the
// two-repository fixture: the commits ahead of the base ref, collapse/expand, the empty/error/offline
// states, a tap opening the commit (onOpenCommit), the flat virtualized patch view (file headers,
// hunk/context/add/remove lines with the diff tokens, binary and too-large files, truncation, a
// long patch that only mounts the rows near the viewport), Back, and the selected repository.
//   nsh test src/features/git/dev/history.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { CALLS_KEY } from "./TrackCEntry";
import { AU, HARBOR } from "./fixture";

const ENTRY = "./TrackCEntry.tsx";
const MAC = { platform: "macos" as const, width: 900, height: 800 };
const PHONE = { platform: "ios" as const, width: 390, height: 844 };
const COMMIT = "a1b2c3d4e5f6";
const SECOND = "b2c3d4e5f6a7";
const HARBOR_COMMIT = "c3d4e5f6a7b8";

interface RecordedCall {
  method: string;
  directory: string;
  args: unknown[];
  refused?: string;
  threw?: string;
}

const calls = (app: App) => JSON.parse(app.storage()[CALLS_KEY] ?? "[]") as RecordedCall[];
const callsOf = (app: App, method: string) => calls(app).filter((call) => call.method === method);
const text = (app: App, id: string) => app.accessibility(`id:${id}`)?.name ?? "";

async function openHistory(options: object = MAC): Promise<App> {
  const app = await open(ENTRY, options);
  await app.waitFor("id:git-branch-button-label");
  await app.host.send("git.surface", { surface: "history" });
  await app.waitFor("id:git-history-list");
  await app.waitFor(`id:git-commit-row-${COMMIT}`);
  return app;
}

async function openDiff(app: App, sha: string): Promise<void> {
  await app.host.send("git.openCommit", { sha });
  await app.waitFor("id:git-commit-diff-list");
}

test("History lists the commits ahead of the base with subject, author, time, short SHA, file count and a local mark", async () => {
  using app = await openHistory();
  expect(text(app, "git-history-heading")).toBe("Commits in aurora");
  expect(text(app, "git-history-count")).toBe("2 ahead of main");
  // Newest first, in the fixture's order.
  const first = app.layout(`id:git-commit-row-${COMMIT}`)!;
  const second = app.layout(`id:git-commit-row-${SECOND}`)!;
  expect(first.y).toBeLessThan(second.y);
  expect(text(app, `git-commit-subject-${COMMIT}`)).toBe("Add jittered retry backoff");
  expect(text(app, `git-commit-subject-${SECOND}`)).toBe("Add jitter test");
  // Each row's meta line names the author and the short SHA (the relative time depends on now).
  expect(app.texts().some((t) => t.startsWith("Rin Okafor · ") && t.endsWith(" · a1b2c3d"))).toBe(true);
  expect(app.texts().some((t) => t.startsWith("Rin Okafor · ") && t.endsWith(" · b2c3d4e"))).toBe(true);
  expect(text(app, `git-commit-files-${COMMIT}`)).toBe("1 file");
  // Only the commit that is not on the remote carries the Local mark.
  expect(app.shows(`id:git-commit-local-${COMMIT}`)).toBe(true);
  expect(app.shows(`id:git-commit-local-${SECOND}`)).toBe(false);
  expect(app.accessibility(`id:git-commit-row-${COMMIT}`)?.role).toBe("button");
  // The rows are NSH's List over a plain array, one cell per commit, keyed by SHA.
  expect(app.count("id:git-history-list")).toBe(1);
  expect(app.count(`id:git-commit-row-${COMMIT}`)).toBe(1);
  // The read used the selected repository, never the session folder.
  expect(callsOf(app, "commits").every((call) => call.directory === AU)).toBe(true);
});

test("the Commits heading collapses and expands the list", async () => {
  using app = await openHistory();
  await app.press("id:git-history-toggle");
  await app.waitUntil(() => app.shows("id:git-history-list") === false);
  expect(app.shows(`id:git-commit-row-${COMMIT}`)).toBe(false);
  // Collapsed, the count is still in the header.
  expect(text(app, "git-history-count")).toBe("2 ahead of main");
  await app.press("id:git-history-toggle");
  await app.waitFor(`id:git-commit-row-${COMMIT}`);
});

test("tapping a commit calls onOpenCommit for its SHA and the commit diff replaces the history; Back returns", async () => {
  using app = await openHistory();
  await app.press(`id:git-commit-row-${SECOND}`);
  await app.waitFor("id:git-commit-diff-list");
  expect(app.shows("id:git-history-section")).toBe(false);
  const diff = callsOf(app, "commitDiff");
  expect(diff).toHaveLength(1);
  expect(diff[0]!.directory).toBe(AU);
  expect(diff[0]!.args).toEqual([SECOND]);
  expect(text(app, "git-commit-diff-title")).toBe("Commit b2c3d4e · aurora");
  expect(text(app, "git-commit-diff-summary")).toBe("1 file changed");
  // Back returns to the working changes list (history), which re-reads.
  await app.press("id:git-commit-diff-back");
  await app.waitFor("id:git-history-section");
  await app.waitFor(`id:git-commit-row-${COMMIT}`);
  expect(app.shows("id:git-commit-diff")).toBe(false);
});

test("the commit diff draws the file header and the patch lines with the diff colors and code font", async () => {
  using app = await openHistory();
  await openDiff(app, COMMIT);
  // Header: Back, short SHA + repository, file count.
  expect(text(app, "git-commit-diff-title")).toBe("Commit a1b2c3d · aurora");
  expect(text(app, "git-commit-diff-summary")).toBe("1 file changed");
  expect(app.accessibility("id:git-commit-diff-back")?.label).toBe("Back to changes");
  // One file header row: status letter, path, +/− counts; screen readers hear "Modified <path>".
  await app.waitFor("id:git-commit-file-src/dispatch/backoff.ts");
  expect(app.texts()).toContain("src/dispatch/backoff.ts");
  expect(app.texts()).toContain("M");
  expect(app.texts()).toContain("+2");
  expect(app.texts()).toContain("-1");
  expect(app.accessibility("label:Modified src/dispatch/backoff.ts")?.name).toBe("Modified src/dispatch/backoff.ts");
  // Every patch line is one row of the flat List, in patch order.
  expect(app.count("id:git-commit-patch-line-row")).toBe(6);
  // The patch lines carry the theme tokens: additions green, deletions red, hunk muted, context default.
  const add = app.spanStyle("text:+  const base = Math.min(30_000, 2 ** attempt * 100);");
  const del = app.spanStyle("text:-  return Math.min(30_000, 2 ** attempt * 100);");
  const hunk = app.spanStyle("text:@@ -1,3 +1,4 @@");
  const context = app.spanStyle("text: export function backoff(attempt: number): number {");
  // The theme's diff-addition / diff-deletion and muted hunk colors (not raw hex in the source).
  expect(add.color).toBe("#7bd88fff");
  expect(del.color).toBe("#fc618dff");
  expect(hunk.color).toBe("#b2b2b2ff");
  expect(context.color).toBe("#e7e7e7ff");
  // Code face at the code size, on every patch line.
  expect(add.fontFamily).toContain("mono");
  expect(add.fontSize).toBe(15);
  // The added and removed rows are tinted with the diff line fills (rgba 0.11 over the surface):
  // row 0 is the hunk header, 1 context, 2 removed, 3 and 4 added, 5 context.
  expect(app.viewStyle("id:git-commit-patch-line-row >> nth=2")?.backgroundColor).toBe("#fc618d1c");
  expect(app.viewStyle("id:git-commit-patch-line-row >> nth=3")?.backgroundColor).toBe("#7bd88f1c");
  expect(app.viewStyle("id:git-commit-patch-line-row >> nth=4")?.backgroundColor).toBe("#7bd88f1c");
  // The hunk header sits on surface2 (from theme.json).
  expect(app.viewStyle("id:git-commit-patch-line-row >> nth=0")?.backgroundColor).toBe("#282828ff");
});

test("a changed line that starts with -- or ++ is colored as a change; only the lines before a file's first hunk are its header", async () => {
  using app = await openHistory();
  const patch = [
    "diff --git a/seed.sql b/seed.sql",
    "--- a/seed.sql",
    "+++ b/seed.sql",
    "@@ -1,2 +1,2 @@",
    "--- drop the old rows",
    "+++i;",
    " select 1;",
  ].join("\n");
  const file = (path: string) => ({ path, status: "modified", additions: 1, deletions: 1, patch, tooLarge: false });
  await app.host.send("git.commitDiffMock", { root: AU, sha: COMMIT, answer: { files: [file("seed.sql"), file("again.sql")], truncated: false } });
  await openDiff(app, COMMIT);
  const fill = (index: number) => app.viewStyle(`id:git-commit-patch-line-row >> nth=${index}`)?.backgroundColor ?? null;
  // The second file's header is a header again.
  for (const start of [0, 7]) {
    expect([1, 2, 4, 5].map((line) => fill(start + line))).toEqual([null, null, "#fc618d1c", "#7bd88f1c"]);
  }
  expect(app.spanStyle("text:--- a/seed.sql >> nth=0").color).toBe("#8e8e8eff");
  expect(app.spanStyle("text:--- drop the old rows >> nth=0").color).toBe("#fc618dff");
  expect(app.spanStyle("text:+++i; >> nth=0").color).toBe("#7bd88fff");
});

test("a commit diff can carry a release-notes patch: both commits of the fixture render their own patches", async () => {
  using app = await openHistory();
  // The second commit adds a test file.
  await openDiff(app, SECOND);
  await app.waitFor("id:git-commit-file-test/jitter.test.ts");
  expect(text(app, "git-commit-diff-title")).toBe("Commit b2c3d4e · aurora");
  expect(app.texts()).toContain("test/jitter.test.ts");
  expect(app.texts()).toContain("A");
  // Its patch lines are the added lines (the fixture's bounded patch has a trailing newline).
  const lines = app.texts().filter((line) => line.startsWith("+import") || line.startsWith("+test"));
  expect(lines).toEqual(['+import { test } from "vitest";', '+test("jitter", () => {});']);
  expect(app.spanStyle('text:+import { test } from "vitest";').color).toBe("#7bd88fff");
});

test("binary files, too-large files and a truncated answer explain themselves instead of showing an empty patch", async () => {
  using app = await openHistory();
  await app.host.send("git.commitDiffMock", {
    root: AU,
    sha: COMMIT,
    answer: {
      truncated: true,
      files: [
        { path: "logo.png", status: "modified", additions: 0, deletions: 0, binary: true },
        { path: "huge.lock", status: "modified", additions: 12000, deletions: 3, tooLarge: true },
      ],
    },
  });
  await openDiff(app, COMMIT);
  await app.waitFor("id:git-commit-diff-truncated");
  expect(app.texts()).toContain("The diff was truncated: some files are not shown.");
  expect(text(app, "git-commit-diff-summary")).toBe("2 files changed");
  // Binary: a file header plus a note, no patch lines.
  await app.waitFor("id:git-commit-file-logo.png");
  expect(text(app, "git-commit-binary-text")).toBe("Binary file");
  // Too large: a file header plus a note naming the file.
  await app.waitFor("id:git-commit-file-huge.lock");
  expect(text(app, "git-commit-toolarge-text")).toBe("Diff too large to show here. It was not loaded.");
  // No patch line rows at all.
  expect(app.count("id:git-commit-patch-line-row")).toBe(0);
  expect(app.shows("id:git-commit-binary-logo.png")).toBe(true);
  // The file header for the too-large file still shows its +/− counts.
  expect(app.texts()).toContain("+12000");
  expect(app.texts()).toContain("-3");
});

test("a renamed file's row in a commit reads old → new", async () => {
  using app = await openHistory();
  const file = { path: "docs/café-hours.md", originalPath: "docs/café.md", status: "renamed", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-8 to 6\n+9 to 5", tooLarge: false };
  await app.host.send("git.commitDiffMock", { root: AU, sha: COMMIT, answer: { files: [file], truncated: false } });
  await openDiff(app, COMMIT);
  const row = "id:git-commit-file-docs/café-hours.md";
  expect(app.shows(`${row} >> text:docs/café.md → docs/café-hours.md`)).toBe(true);
});

test("a commit that changed no files says so", async () => {
  using app = await openHistory();
  await app.host.send("git.commitDiffMock", { root: AU, sha: COMMIT, answer: { files: [], truncated: false } });
  await app.host.send("git.openCommit", { sha: COMMIT });
  await app.waitFor("id:git-commit-diff-empty");
  expect(text(app, "git-commit-diff-empty")).toBe("This commit changed no files.");
  expect(app.shows("id:git-commit-diff-list")).toBe(false);
  expect(app.shows("id:git-commit-diff-title")).toBe(true);
  expect(text(app, "git-commit-diff-title")).toBe("Commit a1b2c3d · aurora");
});

test("a long commit diff only mounts the rows near the viewport, and scrolling brings later lines in", async () => {
  using app = await openHistory();
  // 900 added lines plus the file header: far more than the viewport can hold.
  const patch = ["@@ -0,0 +1,900 @@", ...Array.from({ length: 900 }, (_, i) => `+const item${i} = ${i};`)].join("\n");
  await app.host.send("git.commitDiffMock", {
    root: AU,
    sha: COMMIT,
    answer: {
      files: [{ path: "src/long.ts", status: "added", additions: 900, deletions: 0, patch }],
    },
  });
  await openDiff(app, COMMIT);
  await app.waitFor("id:git-commit-patch-line-row");
  const shown = () => app.texts().map((t) => /^\+const item(\d+) = /.exec(t)).filter(Boolean).map((m) => Number(m![1]));
  // Only a window of the ~900 patch lines exists; the last lines are not laid out yet.
  expect(shown().length).toBeGreaterThan(10);
  expect(shown().length).toBeLessThan(200);
  expect(app.texts()).not.toContain("+const item899 = 899;");
  expect(Math.min(...shown())).toBe(0);
  const scroll = app.layout("id:git-commit-diff-scroll")!;
  const list = app.layout("id:git-commit-diff-list")!;
  // The List is laid out at its full virtual length inside the one Scroll viewport.
  expect(scroll.height).toBeLessThan(MAC.height);
  expect(list.height).toBeGreaterThan(scroll.height * 10);
  // A drag scrolls the window further down the patch: later lines replace the early ones.
  await app.scroll("id:git-commit-diff-scroll", 1200);
  await app.waitUntil(() => Math.max(...shown()) > 100);
  expect(Math.min(...shown())).toBeGreaterThan(20);
  const after = shown();
  expect(after.length).toBeLessThan(200);
  // The file header has scrolled out of the mounted window.
  expect(app.shows("id:git-commit-file-src/long.ts")).toBe(false);
});

test("a long history list only mounts the rows near the viewport, and scrolling reveals later commits", async () => {
  using app = await open(ENTRY, MAC);
  await app.waitFor("id:git-branch-button-label");
  const commits = Array.from({ length: 200 }, (_, i) => ({
    sha: `sha${String(i).padStart(4, "0")}`,
    shortSha: `sha${String(i).padStart(4, "0")}`,
    subject: `Commit ${String(i).padStart(3, "0")}`,
    authorName: "Fixture Author",
    authorDate: "2026-12-14T10:30:00.000Z",
    isOnRemote: true,
    files: [],
  }));
  await app.host.send("git.patch", { root: AU, patch: { commits } });
  await app.host.send("git.surface", { surface: "history" });
  await app.waitFor("id:git-commit-row-sha0000");
  const rendered = () => app.texts().filter((t) => /^Commit \d{3}$/.test(t));
  expect(text(app, "git-history-count")).toBe("200 ahead of main");
  // About 14 rows are within the 360 pt list viewport; the latest commit is not mounted.
  expect(rendered().length).toBeLessThan(40);
  expect(app.shows("id:git-commit-row-sha0199")).toBe(false);
  // The list sits at its full virtual length inside the capped Scroll viewport.
  expect(app.layout("id:git-history-scroll")!.height).toBe(360);
  expect(app.layout("id:git-history-list")!.height).toBeGreaterThan(5000);
  await app.scroll("id:git-history-scroll", 1200);
  await app.waitUntil(() => rendered().some((t) => Number(t.slice(-3)) > 20));
  expect(rendered().length).toBeLessThan(40);
  expect(app.shows("id:git-commit-row-sha0000")).toBe(false);
});

test("no commits ahead of the base shows the empty notice naming the repository and base ref", async () => {
  using app = await open(ENTRY, MAC);
  await app.waitFor("id:git-branch-button-label");
  await app.host.send("git.patch", { root: AU, patch: { commits: [] } });
  await app.host.send("git.surface", { surface: "history" });
  await app.waitFor("id:git-history-empty");
  expect(text(app, "git-history-empty")).toBe("No commits ahead of main in aurora.");
  expect(app.shows("id:git-history-list")).toBe(false);
  expect(text(app, "git-history-count")).toBe("0 ahead of main");
});

test("a history read refusal shows the daemon's text with Retry, and Retry re-reads the commits", async () => {
  using app = await open(ENTRY, MAC);
  await app.waitFor("id:git-branch-button-label");
  await app.host.send("git.fail", { action: "commits", error: "fatal: bad revision 'main...HEAD'" });
  await app.host.send("git.surface", { surface: "history" });
  await app.waitFor("id:git-history-error");
  expect(text(app, "git-history-error")).toBe("fatal: bad revision 'main...HEAD'");
  expect(app.accessibility("id:git-history-error")?.role).toBe("alert");
  expect(app.shows("id:git-history-list")).toBe(false);
  await app.press("id:git-history-retry");
  await app.waitFor(`id:git-commit-row-${COMMIT}`);
  expect(app.shows("id:git-history-error")).toBe(false);
  expect(text(app, "git-history-count")).toBe("2 ahead of main");
});

test("a transport throw reading the commits is caught and shown like a refusal", async () => {
  using app = await open(ENTRY, MAC);
  await app.waitFor("id:git-branch-button-label");
  const message = "The host went away while reading history.";
  await app.host.send("git.throw", { action: "commits", message });
  await app.host.send("git.surface", { surface: "history" });
  await app.waitFor("id:git-history-error");
  expect(text(app, "git-history-error")).toBe(message);
  expect(callsOf(app, "commits")[0]!.threw).toBe(message);
  expect(callsOf(app, "commits")[0]!.directory).toBe(AU);
});

test("a commit-diff refusal and a transport throw are shown plainly with Retry; Retry loads the diff", async () => {
  // Daemon refusal.
  let app = await openHistory();
  try {
    await app.host.send("git.fail", { action: "commitDiff", error: "Commit a1b2c3d was not found." });
    await app.host.send("git.openCommit", { sha: COMMIT });
    await app.waitFor("id:git-commit-diff-error");
    expect(text(app, "git-commit-diff-error")).toBe("Commit a1b2c3d was not found.");
    expect(app.accessibility("id:git-commit-diff-error")?.role).toBe("alert");
    expect(text(app, "git-commit-diff-title")).toBe("Commit a1b2c3d · aurora");
    await app.press("id:git-commit-diff-retry");
    await app.waitFor("id:git-commit-diff-list");
    expect(app.shows("id:git-commit-diff-error")).toBe(false);
    await app.waitFor("id:git-commit-file-src/dispatch/backoff.ts");
  } finally {
    app.dispose();
  }
  // Transport throw.
  app = await openHistory();
  try {
    const message = "The daemon closed the connection reading the commit.";
    await app.host.send("git.throw", { action: "commitDiff", message });
    await app.host.send("git.openCommit", { sha: COMMIT });
    await app.waitFor("id:git-commit-diff-error");
    expect(text(app, "git-commit-diff-error")).toBe(message);
    expect(callsOf(app, "commitDiff")[0]!.threw).toBe(message);
    // Back still works from the error state.
    await app.press("id:git-commit-diff-back");
    await app.waitFor("id:git-history-section");
  } finally {
    app.dispose();
  }
});

test("offline: history and the commit diff say the host is not connected and send no read; back online they load", async () => {
  using app = await open(ENTRY, MAC);
  await app.waitFor("id:git-branch-button-label");
  await app.host.send("git.link", { status: "offline" });
  await app.host.send("git.surface", { surface: "history" });
  await app.waitFor("id:git-history-offline");
  expect(text(app, "git-history-offline")).toBe("Host is not connected");
  expect(app.shows("id:git-history-list")).toBe(false);
  // Opening the commit diff offline shows its offline line too.
  await app.host.send("git.openCommit", { sha: COMMIT });
  await app.waitFor("id:git-commit-diff-offline");
  expect(text(app, "git-commit-diff-offline")).toBe("Host is not connected");
  expect(app.shows("id:git-commit-diff-list")).toBe(false);
  expect(callsOf(app, "commits")).toHaveLength(0);
  expect(callsOf(app, "commitDiff")).toHaveLength(0);
  // Back online the mounted commit diff reads the commit; then Back shows history, also loaded.
  await app.host.send("git.link", { status: "online" });
  await app.waitFor("id:git-commit-diff-list");
  expect(app.shows("id:git-commit-diff-offline")).toBe(false);
  await app.press("id:git-commit-diff-back");
  await app.waitFor("id:git-history-list");
  await app.waitFor(`id:git-commit-row-${COMMIT}`);
  expect(callsOf(app, "commits").every((call) => call.directory === AU)).toBe(true);
  expect(callsOf(app, "commitDiff").every((call) => call.directory === AU)).toBe(true);
});

test("switching the selected repository shows harbor-api's commit list and its commit diff, using harbor-api's root", async () => {
  using app = await openHistory();
  const before = calls(app).length;
  await app.host.send("git.select", { root: HARBOR });
  await app.waitUntil(() => text(app, "git-history-heading") === "Commits in harbor-api");
  await app.waitFor(`id:git-commit-row-${HARBOR_COMMIT}`);
  expect(app.shows(`id:git-commit-row-${COMMIT}`)).toBe(false);
  expect(text(app, `git-commit-subject-${HARBOR_COMMIT}`)).toBe("Prepare release notes");
  expect(app.texts().some((t) => t.startsWith("Mira Sato · ") && t.endsWith(" · c3d4e5f"))).toBe(true);
  expect(text(app, "git-history-count")).toBe("1 ahead of main");
  // Open harbor-api's commit: the title and the request use harbor-api's root.
  await app.press(`id:git-commit-row-${HARBOR_COMMIT}`);
  await app.waitFor("id:git-commit-file-README.md");
  expect(text(app, "git-commit-diff-title")).toBe("Commit c3d4e5f · harbor-api");
  expect(app.texts()).toContain("+Updated readme.");
  const diff = callsOf(app, "commitDiff");
  expect(diff[diff.length - 1]!.directory).toBe(HARBOR);
  expect(diff[diff.length - 1]!.args).toEqual([HARBOR_COMMIT]);
  // Every call after the selection changed acted on harbor-api, never aurora or the session folder.
  expect(calls(app).slice(before).every((call) => call.directory === HARBOR)).toBe(true);
});

test("phone: the commit diff header's Back and the history toggle are 44 pt touch targets, and the patch is readable", async () => {
  using app = await openHistory(PHONE);
  expect(app.layout("id:git-history-toggle")!.height).toBeGreaterThanOrEqual(44);
  const row = app.layout(`id:git-commit-row-${COMMIT}`)!;
  expect(row.height).toBeGreaterThanOrEqual(44);
  await app.press(`id:git-commit-row-${COMMIT}`);
  await app.waitFor("id:git-commit-diff-list");
  expect(app.layout("id:git-commit-diff-back")!.height).toBeGreaterThanOrEqual(44);
  const scroll = app.layout("id:git-commit-diff-scroll")!;
  expect(scroll.width).toBeGreaterThan(300);
  expect(scroll.width).toBeLessThanOrEqual(PHONE.width);
  // The patch lines render within the phone's width.
  expect(app.layout("id:git-commit-file-src/dispatch/backoff.ts")!.width).toBeLessThanOrEqual(PHONE.width);
  await app.waitFor("id:git-commit-patch-line-row");
  // The diff is reachable and Back returns to the history.
  await app.press("id:git-commit-diff-back");
  await app.waitFor("id:git-history-section");
});
