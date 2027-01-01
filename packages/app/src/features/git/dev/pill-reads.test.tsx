// What the composer pill and the Changes tab read from the daemon while files change: a folder of
// many repositories (like ~/coding) must not cost a git.status and a 200-commit git.commits per
// repository on every file write. The fixture counts each repos / status / commits read and the
// replies' JSON bytes; a controlled clock drives the coalescing and the hidden-app gate.
//   nsh test src/features/git/dev/pill-reads.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { FOLDERS } from "../../../core/fixtures";
import { reads } from "./screens";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const PANEL_KEY = "@hoorse:app/side-panel";
const CLOSED_PANEL = JSON.stringify({ version: 1, width: 780, panels: { [`local\u0000${FOLDERS.aurora}\u0000ses_fx_idle`]: { tabs: [], activeTabId: "files", previewTabId: null, open: false } } });
const START = 1_800_000_000_000;
const REPOS = 30;
const DIRTY = 3;
/** One sweep reads the dirty repositories and at most six clean ones (PILL_READS_PER_SWEEP, PILL_CLEAN_PER_SWEEP). */
const SWEEP_READS = DIRTY + 6;

async function openMany(): Promise<App> {
  const app = await open(ENTRY, {
    platform: "macos",
    width: 1440,
    height: 900,
    clock: { time: START },
    storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL },
  });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.host.send("git.many", { count: REPOS, dirty: DIRTY, ahead: 5 });
  // Every dirty repository has one added line: the pill is their uncommitted sum.
  await app.waitFor("text:+3");
  // Let the plugin event's discovery and any sweep settle, then start a clean window.
  await app.clock!.runFor(15_000);
  await app.host.send("git.reads-reset");
  return app;
}

test("a folder of 30 repositories: 40 file writes in one burst cost one sweep, no commits, no discovery", async () => {
  using app = await openMany();
  await app.host.send("git.write", { count: 40 });
  await app.clock!.runFor(2_500);
  const burst = await reads(app);
  expect(burst.counts.commits).toBe(0);
  expect(burst.counts.repos).toBe(0);
  expect(burst.counts.status).toBeGreaterThanOrEqual(DIRTY);
  expect(burst.counts.status).toBeLessThanOrEqual(SWEEP_READS);
});

test("a minute of file writes (one every 1.5 s) costs a sweep every 10 s: bounded status reads, no commits, no discovery", async () => {
  using app = await openMany();
  for (let index = 0; index < 40; index += 1) {
    await app.host.send("git.write", { count: 1 });
    await app.clock!.runFor(1_500);
  }
  await app.clock!.runFor(3_000);
  const minute = await reads(app);
  // The unbatched pill read status and 200 commits from each of the 30 repositories on each of the 40
  // writes: 1200 status reads and 1200 commit reads. Now: a sweep per 10 s of an unbroken stream.
  expect(minute.counts.commits).toBe(0);
  expect(minute.counts.repos).toBe(0);
  expect(minute.counts.status).toBeLessThanOrEqual(SWEEP_READS * 7);
  expect(minute.counts.status).toBeGreaterThanOrEqual(DIRTY * 5);
  // The pill still shows the three dirty repositories' lines.
  expect(app.count("text:+3")).toBeGreaterThan(0);
});

test("discovery runs again only after a branch or plugin event, never for file writes", async () => {
  using app = await openMany();
  await app.host.send("git.write", { count: 5 });
  await app.clock!.runFor(3_000);
  expect((await reads(app)).counts.repos).toBe(0);
  await app.host.send("git.branch-moved");
  await app.clock!.runFor(3_000);
  expect((await reads(app)).counts.repos).toBe(1);
});

test("nothing is read while the app is hidden, and one fresh read runs on return", async () => {
  using app = await openMany();
  await app.setLifecycle("background");
  await app.host.send("git.write", { count: 20 });
  await app.host.send("git.branch-moved");
  await app.clock!.runFor(30_000);
  const hidden = await reads(app);
  expect(hidden.counts.repos + hidden.counts.status + hidden.counts.commits).toBe(0);
  await app.setLifecycle("active");
  await app.clock!.runFor(1_500);
  const back = await reads(app);
  expect(back.counts.repos).toBe(1);
  expect(back.counts.status).toBeGreaterThanOrEqual(DIRTY);
  expect(back.counts.commits).toBe(0);
});

test("the open Changes tab reads the commits once per slow burst of file writes, a branch event or an action, never once per write", async () => {
  using app = await openMany();
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  // The file list can be squeezed to nothing beside the commit box and 5 commits of history in a 900 pt
  // window; the history section shows the tab has read.
  await app.waitFor("id:git-history-section");
  await app.clock!.runFor(3_000);
  await app.host.send("git.reads-reset");
  await app.host.send("git.write", { count: 20 });
  await app.clock!.runFor(7_000);
  const writes = await reads(app);
  // The tab's summary and C's history each read the commits once, after 5 s of quiet (not 20 times).
  expect(writes.counts.commits).toBeLessThanOrEqual(2);
  // The tab's own repository status follows the writes (once, coalesced).
  expect(writes.counts.status).toBeGreaterThan(0);
  expect(writes.counts.status).toBeLessThanOrEqual(SWEEP_READS * 2 + 2);
  await app.host.send("git.reads-reset");
  await app.host.send("git.branch-moved");
  await app.clock!.runFor(3_000);
  expect((await reads(app)).counts.commits).toBeGreaterThanOrEqual(1);
});

test("the open Changes tab reads nothing while the app is hidden and reads again on return", async () => {
  using app = await openMany();
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  // The file list can be squeezed to nothing beside the commit box and 5 commits of history in a 900 pt
  // window; the history section shows the tab has read.
  await app.waitFor("id:git-history-section");
  await app.clock!.runFor(3_000);
  await app.host.send("git.reads-reset");
  await app.setLifecycle("background");
  await app.host.send("git.write", { count: 10 });
  await app.host.send("git.branch-moved");
  await app.clock!.runFor(30_000);
  const hidden = await reads(app);
  expect(hidden.counts.repos + hidden.counts.status + hidden.counts.commits).toBe(0);
  await app.setLifecycle("active");
  await app.clock!.runFor(1_500);
  const back = await reads(app);
  expect(back.counts.status).toBeGreaterThan(0);
});

test("a session folder that is itself a repository: 20 file writes cost a few coalesced reads, not one per write", async () => {
  using app = await open(ENTRY, {
    platform: "macos",
    width: 1440,
    height: 900,
    clock: { time: START },
    storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL },
  });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-history-section");
  await app.clock!.runFor(15_000);
  await app.host.send("git.reads-reset");
  // Writes at the repository root itself, the case a nested repository's events never reach.
  for (let index = 0; index < 20; index += 1) {
    await app.host.send("git.write", { count: 1 });
    await app.clock!.runFor(500);
  }
  await app.clock!.runFor(6_000);
  const writes = await reads(app);
  // The slow history beat reads the commits once for the tab's summary and once for the history section.
  expect(writes.counts.commits).toBeLessThanOrEqual(4);
  expect(writes.counts.repos).toBe(0);
  // About 16 s of writes: a status read per surface (tab, commit box, sync) for each coalesced burst,
  // not one per write.
  expect(writes.counts.status).toBeLessThanOrEqual(12);
});

test("the open Changes tab re-reads after a tool succeeds or a run ends in its folder, and not elsewhere", async () => {
  using app = await open(ENTRY, {
    platform: "macos",
    width: 1440,
    height: 900,
    clock: { time: START },
    storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL },
  });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-history-section");
  await app.clock!.runFor(15_000);
  const listed = () => app.accessibility("id:git-summary-uncommitted")?.name;
  const before = listed();
  await app.host.send("git.reads-reset");
  // The write itself says nothing, and a tool in another folder is not this tab's business.
  await app.host.send("git.agent-wrote", { file: "one.ts" });
  await app.host.send("git.event", { type: "session.tool.success", directory: "/somewhere/else", sessionID: "ses_fx_idle" });
  await app.clock!.runFor(8_000);
  expect((await reads(app)).counts.status).toBe(0);
  expect(listed()).toBe(before);
  // A tool that succeeded here: one read for each surface (tab, commit box, sync actions).
  await app.host.send("git.reads-reset");
  await app.host.send("git.event", { type: "session.tool.success", directory: FOLDERS.aurora, sessionID: "ses_fx_idle" });
  await app.clock!.runFor(2_000);
  const tool = await reads(app);
  expect(tool.counts.status).toBeGreaterThanOrEqual(1);
  expect(tool.counts.status).toBeLessThanOrEqual(3);
  // The open file's diff is read again, once.
  expect(tool.counts.diff).toBe(1);
  expect(listed()).not.toBe(before);
  // A run's end names only its session, whose folder this is. The commits follow on their slower beat.
  await app.clock!.runFor(6_000);
  await app.host.send("git.agent-wrote", { file: "two.ts" });
  await app.host.send("git.reads-reset");
  const afterTool = listed();
  await app.host.send("git.event", { type: "session.execution.succeeded", sessionID: "ses_fx_idle" });
  await app.clock!.runFor(7_000);
  const run = await reads(app);
  expect(run.counts.status).toBeGreaterThanOrEqual(1);
  expect(run.counts.commits).toBeGreaterThanOrEqual(1);
  expect(listed()).not.toBe(afterTool);
  // Nothing while the app is hidden.
  await app.host.send("git.reads-reset");
  await app.setLifecycle("background");
  await app.host.send("git.event", { type: "session.tool.success", directory: FOLDERS.aurora, sessionID: "ses_fx_idle" });
  await app.clock!.runFor(8_000);
  const hidden = await reads(app);
  expect(hidden.counts.status + hidden.counts.commits).toBe(0);
});

test("an edit during the pill's first read of the totals reads them again", async () => {
  using app = await open(ENTRY, {
    platform: "macos",
    width: 1440,
    height: 900,
    clock: { time: START },
    storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL, "@hoorse:git-dev/hold-diff": "1" },
  });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  await app.clock!.runFor(1_000);
  // Written after the first look at the status, while the totals are still being read.
  await app.host.send("git.agent-wrote", { file: "late.ts" });
  await app.host.send("git.event", { type: "session.tool.success", directory: FOLDERS.aurora, sessionID: "ses_fx_idle" });
  await app.clock!.runFor(4_000);
  await app.host.send("git.release-diff");
  await app.clock!.runFor(1_000);
  await app.waitFor("id:composer-diff-stat-pill");
  // The seeded +7 −1 and the new file's line.
  expect(app.accessibility("id:composer-diff-stat-pill")?.name).toBe("Changes: +8 −1");
});

/** Steps the clock and fails the moment the pill is not on screen. */
async function stayVisible(app: App, steps: number, stepMs: number, when: string): Promise<void> {
  for (let index = 0; index < steps; index += 1) {
    await app.clock!.runFor(stepMs);
    if (!app.shows("id:composer-diff-stat-pill")) throw new Error(`the pill went blank ${when}, after ${(index + 1) * stepMs} ms`);
  }
}

test("the pill keeps its last value while the app is hidden and across the fresh read on return (a folder of repositories)", async () => {
  using app = await openMany();
  const label = () => app.accessibility("id:composer-diff-stat-pill")?.name;
  expect(label()).toBe("Changes: +3 −0");
  await app.setLifecycle("background");
  await stayVisible(app, 20, 500, "while hidden");
  expect(label()).toBe("Changes: +3 −0");
  await app.setLifecycle("active");
  await stayVisible(app, 60, 50, "on return");
  expect(label()).toBe("Changes: +3 −0");
});

test("the pill keeps its last value while the app is hidden and across the fresh read on return (a folder that is one repository)", async () => {
  using app = await open(ENTRY, {
    platform: "macos",
    width: 1440,
    height: 900,
    clock: { time: START },
    storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL },
  });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.clock!.runFor(5_000);
  const label = app.accessibility("id:composer-diff-stat-pill")?.name;
  expect(label).toMatch(/^Changes: \+\d+ −\d+$/);
  await app.setLifecycle("background");
  await stayVisible(app, 20, 500, "while hidden");
  await app.setLifecycle("active");
  await stayVisible(app, 60, 50, "on return");
  expect(app.accessibility("id:composer-diff-stat-pill")?.name).toBe(label);
});

test("a daemon without the cheap history read gets no history read per tool, only when a run ends", async () => {
  using app = await open(ENTRY, {
    platform: "macos",
    width: 1440,
    height: 900,
    clock: { time: START },
    storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL },
  });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  await app.host.send("git.old-daemon");
  await app.waitFor("id:composer-diff-stat-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-history-section");
  await app.clock!.runFor(15_000);
  await app.host.send("git.reads-reset");
  await app.host.send("git.event", { type: "session.tool.success", directory: FOLDERS.aurora, sessionID: "ses_fx_idle" });
  await app.clock!.runFor(40_000);
  const tool = await reads(app);
  expect(tool.counts.status).toBeGreaterThan(0);
  expect(tool.counts.commits).toBe(0);
  await app.host.send("git.reads-reset");
  await app.host.send("git.event", { type: "session.execution.succeeded", sessionID: "ses_fx_idle" });
  await app.clock!.runFor(40_000);
  expect((await reads(app)).counts.commits).toBeGreaterThan(0);
});

test("choosing another file in the Changes tab reads its diff and the status once, not the commits", async () => {
  using app = await open(ENTRY, {
    platform: "macos",
    width: 1440,
    height: 900,
    clock: { time: START },
    storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL },
  });
  await app.waitFor("id:session-composer", { timeout: 15000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:git-diff-list");
  await app.waitFor("id:git-history-section");
  await app.clock!.runFor(15_000);
  await app.host.send("git.reads-reset");
  await app.press("id:git-file-untracked-test/jitter.test.ts");
  await app.clock!.runFor(2_000);
  const chosen = await reads(app);
  expect(chosen.counts.diff).toBe(1);
  expect(chosen.counts.status).toBe(1);
  expect(chosen.counts.commits).toBe(0);
  // Clicks during a slow read don't add their own, and a change they find doesn't look for repositories again.
  await app.host.send("git.outside", { commit: ["src/dispatch/backoff.ts"] });
  await app.host.send("git.reads-reset");
  await app.host.send("git.hold-status");
  for (const file of ["unstaged-src/dispatch/backoff.ts", "untracked-test/jitter.test.ts", "unstaged-src/dispatch/backoff.ts", "untracked-test/jitter.test.ts"]) {
    await app.press("id:git-file-" + file);
    await app.clock!.runFor(100);
  }
  await app.host.send("git.release-status");
  await app.waitUntil(() => app.count("id:git-file-unstaged-src/dispatch/backoff.ts") === 0);
  await app.clock!.runFor(2_000);
  const found = await reads(app);
  expect(found.counts.status).toBeLessThanOrEqual(5);
  expect(found.counts.repos ?? 0).toBe(0);
});
