// Idle wakeups over the fixture Core: the real shell and features in the three states of
// docs/idle-wakeups.md (visible and idle, hidden, visible with a chat open), five simulated minutes
// each on a paused manual clock stepped a second at a time; and History's age clock: stopped
// hidden, current on return, unchanged visible.
//   nsh test src/app/idle-wakeups.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./testing/idle-wakeups-app.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const START = 1_800_000_000_000;
const FILTERS_KEY = "@hoorse:history-filters";
const HISTORY = { kind: "history" };
const CHAT = { kind: "session", hostId: "local", sessionId: "ses_fx_timeline" };
const FIVE_MINUTES = 5 * 60_000;
const STEP_MS = 1000;

interface TimerCount {
  created: number;
  fires: number;
}
interface Snapshot {
  seq: number;
  timers: Record<string, TimerCount>;
  counters: Record<string, number>;
}

const reportText = (app: App) => app.texts().find((text) => text.startsWith("IDLE_REPORT "));

/** Presses Report and returns the fresh snapshot (waits for the new sequence number). */
async function snapshot(app: App): Promise<Snapshot> {
  const previous = /"seq":(\d+)/.exec(reportText(app) ?? "")?.[1];
  const seq = previous ? Number(previous) + 1 : 1;
  await app.press("id:idle-report");
  await app.waitUntil(() => (reportText(app) ?? "").includes(`"seq":${seq}`));
  return JSON.parse(reportText(app)!.slice("IDLE_REPORT ".length)) as Snapshot;
}

async function mark(app: App): Promise<void> {
  await app.press("id:idle-mark");
  await app.waitUntil(() => reportText(app) === undefined);
}

async function waitForLocalDaemon(app: App): Promise<void> {
  await app.waitUntil(() => app.texts().includes("local-daemon ready"));
}

/** Stepped a second at a time from the paused clock: every interval of a second or more fires on time. */
async function runFiveMinutes(app: App): Promise<void> {
  for (let elapsed = 0; elapsed < FIVE_MINUTES; elapsed += STEP_MS) await app.clock!.fastForward(STEP_MS);
}

/** Lets startup one-shots settle (folder identities, folder requests) before the counters reset. */
async function settle(app: App): Promise<void> {
  for (let elapsed = 0; elapsed < 6_000; elapsed += STEP_MS) await app.clock!.fastForward(STEP_MS);
}

/** `GET /api/vcs` calls (branch labels) counted by the fixture transport since Mark. */
const vcsCalls = (current: Snapshot) => current.counters["transport.call GET /api/vcs"] ?? 0;

function timerFires(current: Snapshot, match: { file?: string; delay?: number; kind?: "timeout" | "interval" }): number {
  let total = 0;
  for (const [key, entry] of Object.entries(current.timers)) {
    const parsed = /^(timeout|interval) (\d+)ms @ (.+)$/.exec(key);
    if (!parsed) continue;
    if (match.kind && parsed[1] !== match.kind) continue;
    if (match.delay !== undefined && Number(parsed[2]) !== match.delay) continue;
    if (match.file && !parsed[3]!.includes(match.file)) continue;
    total += entry.fires;
  }
  return total;
}

function logMeasure(state: string, current: Snapshot): void {
  // Skip fixture stream pacing timers (one-shot waitForQuiet / dormant recover timeouts).
  const timers = Object.fromEntries(
    Object.entries(current.timers).filter(
      ([key, entry]) => entry.fires > 0 && !key.includes("waitForQuiet") && !key.startsWith("timeout 30000ms @ recover"),
    ),
  );
  console.log(`IDLE_MEASURE ${JSON.stringify({ state, timers, counters: current.counters })}`);
}

async function openFixture(route: object, storage: Record<string, string> = {}, time = START): Promise<App> {
  const app = await open(ENTRY, {
    ...WINDOW,
    clock: { time },
    storage: { "@hoorse:app/last-route": JSON.stringify(route), ...storage },
  });
  app.clock!.pause();
  await app.waitFor("id:idle-mark");
  return app;
}

async function readyHistory(app: App, summary: string): Promise<void> {
  await app.waitFor("id:history-screen");
  await app.waitUntil(() => app.texts().includes(summary));
}

const filters = (age: "custom", ageDays: number) =>
  JSON.stringify({ state: { subagents: "hide", age, ageDays }, version: 0 });

test("idle wakeups: visible and idle for five simulated minutes", async () => {
  using app = await openFixture(HISTORY);
  await readyHistory(app, "3 of 4 sessions");
  await waitForLocalDaemon(app);
  await settle(app);
  await mark(app);
  await runFiveMinutes(app);
  const current = await snapshot(app);
  logMeasure("visible-idle", current);
  // Two: History's age clock and the Board row's read (BOARD.navPollMs); the hidden app has neither.
  expect(timerFires(current, { delay: 300_000 })).toBe(2);
  // The fixture's app owns no daemon, so no crash check runs (local-daemon.ts).
  expect(timerFires(current, { delay: 5_000 })).toBe(0);
  // Visible: same branch-read cadence and the row still shows its branch.
  expect(vcsCalls(current)).toBe(20);
  expect(app.layout("id:sidebar-session-row-ses_fx_idle >> id:sidebar-workspace-branch >> text:main")).not.toBeNull();
}, 240_000);

test("idle wakeups: hidden for five simulated minutes", async () => {
  using app = await openFixture(HISTORY);
  await readyHistory(app, "3 of 4 sessions");
  await waitForLocalDaemon(app);
  await settle(app);
  await app.setLifecycle("background");
  await mark(app);
  await runFiveMinutes(app);
  const current = await snapshot(app);
  logMeasure("hidden", current);
  expect(timerFires(current, { delay: 300_000 })).toBe(0);
  // Hidden: the minute clock still re-renders the rows, but a stale branch is not read.
  expect(vcsCalls(current)).toBe(0);
}, 240_000);

test("idle wakeups: visible with a chat open for five simulated minutes", async () => {
  using app = await openFixture(CHAT);
  await app.waitFor("id:background-work-pill");
  await waitForLocalDaemon(app);
  await settle(app);
  // Mark before opening the panel: pressing an overlay button would close the popover and unmount
  // the Elapsed timer under measurement.
  await mark(app);
  await app.press("id:background-work-pill");
  await app.waitFor("text:bun run dev");
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("Shell · ")));
  await runFiveMinutes(app);
  const current = await snapshot(app);
  logMeasure("visible-chat", current);
  // Already fixed on the base: the background-work Elapsed timer runs only while seen.
  expect(timerFires(current, { delay: 1000 })).toBeGreaterThanOrEqual(300);
}, 240_000);

test("History's age clock stops hidden, is current at once on return, and keeps its visible count", async () => {
  // The fixture's archivedFailed session is three days old at START; the clock starts a minute earlier,
  // so it is not yet older than three days at mount and crosses the line during the hidden five minutes.
  using app = await openFixture(HISTORY, { [FILTERS_KEY]: filters("custom", 3) }, START - 60_000);
  await readyHistory(app, "2 of 4 sessions");
  expect(app.shows("id:session-ses_fx_archived_failed")).toBe(false);
  await waitForLocalDaemon(app);
  await mark(app);
  await app.setLifecycle("background");
  await runFiveMinutes(app);
  const hidden = await snapshot(app);
  // Red on the base: its interval fired once hidden (5 min period), refreshing the age clock.
  expect(timerFires(hidden, { delay: 300_000 })).toBe(0);
  expect(app.shows("id:session-ses_fx_archived_failed")).toBe(false);

  // Back on screen the clock is current at once: the session has crossed the three-day line.
  await app.setLifecycle("active");
  await app.waitUntil(() => app.shows("id:session-ses_fx_archived_failed"));
  // Visible for the next five minutes still refreshes once, as before, and the Board row reads once.
  await mark(app);
  await runFiveMinutes(app);
  const visible = await snapshot(app);
  expect(timerFires(visible, { delay: 300_000 })).toBe(2);
}, 240_000);

test("branch labels: a change while hidden is not read until the return, then each shown Git folder is read once", async () => {
  using app = await openFixture(HISTORY);
  await readyHistory(app, "3 of 4 sessions");
  await waitForLocalDaemon(app);
  const branchShown = (branch: string) =>
    app.count(`id:sidebar-session-row-ses_fx_idle >> id:sidebar-workspace-branch >> text:${branch}`) > 0;
  await app.waitUntil(() => branchShown("main"));
  await settle(app);
  await mark(app);
  await app.setLifecycle("background");
  // The repository changes branch while hidden without an event: the row would read it on its next ask if visible.
  await app.host.send("dev.idle.branch", { directory: "/Users/demo/code/aurora", branch: "hidden-change", event: false });
  await runFiveMinutes(app);
  const hidden = await snapshot(app);
  // Red on the base: the minute clock re-rendered the rows, they asked, and four folders were read every minute (20).
  expect(vcsCalls(hidden)).toBe(0);
  expect(branchShown("hidden-change")).toBe(false);
  await app.setLifecycle("active");
  await app.waitUntil(() => branchShown("hidden-change"));
  const back = await snapshot(app);
  // The return invalidates the host: each of the four Git folders the rows show is read once.
  expect(vcsCalls(back)).toBe(4);
}, 240_000);

test("branch labels: an event while hidden marks the folder stale, reads nothing, and the return reads each shown Git folder once", async () => {
  using app = await openFixture(HISTORY);
  await readyHistory(app, "3 of 4 sessions");
  await waitForLocalDaemon(app);
  const branchShown = (branch: string) =>
    app.count(`id:sidebar-session-row-ses_fx_idle >> id:sidebar-workspace-branch >> text:${branch}`) > 0;
  await app.waitUntil(() => branchShown("main"));
  await settle(app);
  await mark(app);
  await app.setLifecycle("background");
  // vcs.branch.updated while hidden: the folder is stale, no read runs.
  await app.host.send("dev.idle.branch", { directory: "/Users/demo/code/aurora", branch: "event-change" });
  await runFiveMinutes(app);
  const hidden = await snapshot(app);
  expect(vcsCalls(hidden)).toBe(0);
  expect(branchShown("event-change")).toBe(false);
  await app.setLifecycle("active");
  await app.waitUntil(() => branchShown("event-change"));
  const back = await snapshot(app);
  expect(vcsCalls(back)).toBe(4);
}, 240_000);
