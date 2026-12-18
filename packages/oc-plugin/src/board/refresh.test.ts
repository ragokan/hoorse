import { afterEach, beforeEach, expect, test } from "bun:test";
import { clearWorkCache } from "../work/cache";
import { stopProcessLoop } from "../runtime/process-loop";
import { resetProjectScope } from "../work/graphql";
import {
  boardDeps,
  fakeGhHarness,
  memoryStorage,
  prNode,
  syntheticProject,
  type BoardGh,
  type BoardGhData,
} from "./fixtures";
import { mineKey, parseMineKey, readMine } from "./mine-read";
import { parseProjectKey, projectKey, readProject } from "./project";
import { readPulls } from "./pulls";
import { sinceIso } from "./query";
import {
  boardRefreshRunning,
  createBoardRefresh,
  REFRESHERS,
  startBoardRefresh,
  type Refresher,
} from "./refresh";
import { createReader, KEPT_SLOTS } from "./reader";
import { boardSettings, cleanupBoardSettings } from "./settings-fixture";
import { BOARD, DEFAULT_BOARD_SOURCES } from "./shared";

const harness = fakeGhHarness();
const argv = process.argv;
beforeEach(() => {
  clearWorkCache();
  resetProjectScope();
});
afterEach(async () => {
  process.argv = argv;
  stopProcessLoop(Symbol.for("opencode-improved.board.refresh.v1"));
  await cleanupBoardSettings();
  await harness.cleanup();
});

const PROJECT = "acme-co/projects/1";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The device's local midnight, and noon of that day. */
const SINCE = Date.UTC(2026, 11, 18);
const T0 = SINCE + 12 * HOUR;
const MIN = 60_000;

const data = (extra: Partial<BoardGhData> = {}): BoardGhData => ({
  login: "octo",
  mine: { authored: [prNode({ number: 7, repo: "acme-co/acme-web", title: "Seven" })] },
  projects: { [PROJECT]: syntheticProject(5) },
  ...extra,
});

/** A fake gh, a clock the test moves, and the Board's deps over plugin storage kept across a "restart". */
async function world(extra: Partial<BoardGhData> = {}) {
  const gh = await harness.install(data(extra));
  const clock = { t: T0 };
  const storage = memoryStorage();
  const now = () => clock.t;
  const start = () => boardDeps({ now, reuse: { reuseMs: BOARD.pollMs }, keep: storage });
  const w = {
    gh,
    clock,
    storage,
    now,
    deps: start(),
    sources: DEFAULT_BOARD_SOURCES,
    /** A restart: new deps over the same storage. */
    restart() {
      w.deps = start();
    },
    /** A device opens My work and the Project view. */
    async open() {
      await readMine(w.deps, { since: SINCE }, w.sources);
      await readProject(w.deps, { project: PROJECT });
      await Bun.sleep(0);
    },
    refresh(over: Partial<Parameters<typeof createBoardRefresh>[0]> = {}) {
      return createBoardRefresh({
        deps: () => w.deps,
        sources: async () => w.sources,
        now,
        sleep: async () => undefined,
        ...over,
      });
    },
    reads: () => ({
      mine: gh.ops().filter((op) => op === "BoardMine").length,
      project: gh.ops().filter((op) => op === "BoardProject").length,
    }),
  };
  return w;
}

const signal = () => new AbortController().signal;
const keptWrites = (storage: ReturnType<typeof memoryStorage>, slot: string) =>
  storage.writes.filter((key) => key === `board/kept/v1/${slot}`);

test("the first pass is 30 s after start, the next 5 min after the previous one ends", async () => {
  const w = await world();
  await w.open();
  const controller = new AbortController();
  const seen: { ms: number; mine: number; project: number }[] = [];
  await w
    .refresh({
      sleep: async (ms) => {
        seen.push({ ms, ...w.reads() });
        w.clock.t += ms;
        if (seen.length === 4) controller.abort();
      },
    })
    .run(controller.signal);
  // Sleeps come before the pass they time: 30 s (T0+30 s is under 4 min since the app's read, so the first
  // pass reads nothing), then 5 min each. Each later pass reads both slots.
  expect(seen).toEqual([
    { ms: 30_000, mine: 1, project: 1 },
    { ms: 300_000, mine: 1, project: 1 },
    { ms: 300_000, mine: 2, project: 2 },
    { ms: 300_000, mine: 3, project: 3 },
  ]);
});

/** A Location's context: its options, and plugin storage. */
const location = (options: Record<string, unknown>) => ({
  options,
  storage: Object.assign(memoryStorage(), { scan: async () => [] }) as never,
});

test("nothing starts without the option, or on a service that does not own the process", async () => {
  process.argv = ["bun", "opencode", "serve"];
  startBoardRefresh(location({}));
  expect(boardRefreshRunning()).toBe(false);
  startBoardRefresh(location({ boardRefresh: false }));
  startBoardRefresh(location({ boardRefresh: "yes" }));
  expect(boardRefreshRunning()).toBe(false);
  process.argv = ["bun", "opencode", "serve", "--stdio"];
  startBoardRefresh(location({ boardRefresh: true }));
  expect(boardRefreshRunning()).toBe(false);
});

test("two Locations run one loop, which lives on when they unload", async () => {
  process.argv = ["bun", "opencode", "serve"];
  startBoardRefresh(location({ boardRefresh: true }));
  startBoardRefresh(location({ boardRefresh: true }));
  expect(boardRefreshRunning()).toBe(true);
  // No release exists: OpenCode unloading every Location leaves the loop running (process-loop.test.ts holds
  // the rest of it, and board/refresh.e2e.test.ts the real unload).
  await Bun.sleep(20);
  expect(boardRefreshRunning()).toBe(true);
});

test("a pass that is still running makes the next one skip", async () => {
  const w = await world();
  await w.open();
  w.clock.t += 10 * MIN;
  w.gh.set(data({ delayMs: 300 }));
  const loop = w.refresh();
  const first = loop.pass(signal());
  const second = await loop.pass(signal());
  expect(second).toEqual({ kind: "busy" });
  expect(await first).toEqual({ kind: "ok" });
  // One read of each, besides the app's.
  expect(w.reads()).toEqual({ mine: 2, project: 2 });
  // The lock is released: the next pass runs.
  w.clock.t += 10 * MIN;
  expect(await loop.pass(signal())).toEqual({ kind: "ok" });
  expect(w.reads()).toEqual({ mine: 3, project: 3 });
});

test("an app read that is already running is joined: one gh call", async () => {
  const w = await world();
  await w.open();
  w.clock.t += 10 * MIN;
  w.gh.set(data({ delayMs: 400 }));
  // The device asks again; the stale answer is at once and the read behind it takes 400 ms.
  const asked = await readProject(w.deps, { project: PROJECT });
  expect(asked.stale).toBe(true);
  while (w.reads().project < 2) await Bun.sleep(5);
  expect(await w.refresh().pass(signal())).toEqual({ kind: "ok" });
  expect(w.reads().project).toBe(2);
  expect(w.gh.ops().filter((op) => op === "BoardCards")).toHaveLength(2);
});

test("a slot read under 4 minutes ago is skipped, and read from 4 minutes", async () => {
  const w = await world();
  await w.open();
  const loop = w.refresh();
  w.clock.t += BOARD.refreshSkipMs - 1;
  await loop.pass(signal());
  expect(w.reads()).toEqual({ mine: 1, project: 1 });
  w.clock.t += 1;
  await loop.pass(signal());
  expect(w.reads()).toEqual({ mine: 2, project: 2 });
  // Its own read counts: not again until 4 minutes after it.
  w.clock.t += 3 * MIN;
  await loop.pass(signal());
  expect(w.reads()).toEqual({ mine: 2, project: 2 });
});

test("a slot nobody has asked for in 7 days is skipped, and one asked for just inside it is read", async () => {
  const w = await world();
  await w.open();
  const loop = w.refresh();
  w.clock.t += BOARD.refreshAskedMs - MIN;
  await loop.pass(signal());
  // The reading is a week old, past the day it may be shown, and is still the one that is brought back.
  expect(w.reads()).toEqual({ mine: 2, project: 2 });
  const quiet = await world();
  await quiet.open();
  quiet.clock.t += BOARD.refreshAskedMs;
  await quiet.refresh().pass(signal());
  expect(quiet.reads()).toEqual({ mine: 1, project: 1 });
});

test("a slot that was never asked for is not read, kept or not", async () => {
  const w = await world();
  await w.open();
  // A reading kept before this version recorded asks: no record.
  for (const key of w.storage.values.keys())
    if (key.startsWith("board/asked/")) w.storage.values.delete(key);
  w.restart();
  w.clock.t += 10 * MIN;
  await w.refresh().pass(signal());
  expect(w.reads()).toEqual({ mine: 1, project: 1 });
});

test("slots are read one after another, never together", async () => {
  const w = await world();
  await w.open();
  w.clock.t += 10 * MIN;
  const events: string[] = [];
  const slow =
    (name: string): Refresher =>
    async () => {
      events.push(`${name} start`);
      await Bun.sleep(15);
      events.push(`${name} end`);
      return { ok: true, value: null, stale: false };
    };
  await w
    .refresh({ refreshers: { "board:mine:": slow("mine"), "board:project:": slow("project") } })
    .pass(signal());
  expect(events).toEqual(["mine start", "mine end", "project start", "project end"]);
});

test("My work's since rolls forward to the current day, so the first open of a new day is at once", async () => {
  const w = await world();
  await w.open();
  w.clock.t = SINCE + 2 * DAY + 3 * HOUR;
  await w.refresh().pass(signal());
  const rolled = SINCE + 2 * DAY;
  const call = w.gh.calls().findLast((entry) => entry.op === "BoardMine")!;
  expect(call.query).toContain(sinceIso(rolled));
  const kept = await w.deps.reader.kept();
  expect(kept.map((entry) => entry.key)).toContain(mineKey(rolled, 0));
  // The device's first open of that day is answered from the refreshed reading, with no call.
  const before = w.reads().mine;
  const answer = await readMine(w.deps, { since: rolled }, w.sources);
  expect(answer.stale).toBe(false);
  expect(answer.entries.length).toBeGreaterThan(0);
  expect(w.reads().mine).toBe(before);
});

test("the keys it reads back are the keys the readers write", () => {
  expect(parseMineKey(mineKey(SINCE, 3))).toBe(SINCE);
  expect(parseMineKey(mineKey(SINCE, 3, ["northwind", "aurora"]))).toBe(SINCE);
  expect(parseProjectKey(projectKey("Acme-Co/projects/1", ["northwind", "aurora"]))).toBe(
    "acme-co/projects/1",
  );
  expect(parseMineKey("board:project:acme-co/projects/1")).toBeUndefined();
  expect(parseProjectKey(projectKey("Acme-Co/projects/1"))).toBe("acme-co/projects/1");
  expect(parseProjectKey("board:mine:1:0")).toBeUndefined();
  expect(parseProjectKey("board:project:not-a-project")).toBeUndefined();
  expect(Object.keys(REFRESHERS)).toEqual(["board:mine:", "board:project:", "board:pulls:"]);
});

test("a kept reading is written only when it changed while the loop runs", async () => {
  const w = await world();
  await w.open();
  const loop = w.refresh();
  expect(keptWrites(w.storage, "board:mine:")).toHaveLength(1);
  for (let pass = 0; pass < 4; pass++) {
    w.clock.t += 5 * MIN;
    await loop.pass(signal());
    await Bun.sleep(0);
  }
  expect(w.reads()).toEqual({ mine: 5, project: 5 });
  expect(keptWrites(w.storage, "board:mine:")).toHaveLength(1);
  expect(keptWrites(w.storage, "board:project:")).toHaveLength(1);
  // A change is written at once.
  w.gh.set(
    data({ mine: { authored: [prNode({ number: 8, repo: "acme-co/acme-web", title: "Eight" })] } }),
  );
  w.clock.t += 5 * MIN;
  await loop.pass(signal());
  await Bun.sleep(0);
  expect(keptWrites(w.storage, "board:mine:")).toHaveLength(2);
  expect(keptWrites(w.storage, "board:project:")).toHaveLength(1);
});

test("the loop's own reads are not asks: with nobody opening the Board it ends after 7 days", async () => {
  const w = await world();
  await w.open();
  const loop = w.refresh();
  const asks = () => w.storage.writes.filter((key) => key.startsWith("board/asked/"));
  const before = asks().length;
  for (let pass = 0; pass < 10; pass++) {
    w.clock.t += 5 * MIN;
    await loop.pass(signal());
  }
  expect(asks()).toHaveLength(before);
  w.clock.t = T0 + BOARD.refreshAskedMs;
  const reads = w.reads();
  await loop.pass(signal());
  expect(w.reads()).toEqual(reads);
});

test("a restarted service reads what devices asked for within 30 s of starting", async () => {
  const w = await world();
  await w.open();
  w.clock.t += 20 * MIN;
  w.restart();
  const controller = new AbortController();
  const seen: { ms: number; mine: number; project: number }[] = [];
  await w
    .refresh({
      sleep: async (ms) => {
        seen.push({ ms, ...w.reads() });
        if (seen.length === 1) w.clock.t += ms;
        else controller.abort();
      },
    })
    .run(controller.signal);
  expect(seen).toEqual([
    { ms: 30_000, mine: 1, project: 1 },
    { ms: 300_000, mine: 2, project: 2 },
  ]);
  // And the reading is fresh for the device that opens next.
  const answer = await readMine(w.deps, { since: SINCE }, w.sources);
  expect(answer.stale).toBe(false);
});

test("a pass that throws is survived: the loop sleeps and carries on", async () => {
  const w = await world();
  await w.open();
  w.clock.t += 10 * MIN;
  const controller = new AbortController();
  const delays: number[] = [];
  const reports: string[] = [];
  let calls = 0;
  await w
    .refresh({
      refreshers: {
        "board:mine:": async () => {
          if (++calls === 1) throw new Error("storage exploded");
          return { ok: true, value: null, stale: false };
        },
      },
      report: (message) => reports.push(message),
      sleep: async (ms) => {
        delays.push(ms);
        w.clock.t += 10 * MIN;
        if (delays.length === 3) controller.abort();
      },
    })
    .run(controller.signal);
  expect(delays).toHaveLength(3);
  expect(calls).toBe(2);
  expect(reports).toHaveLength(1);
});

test("gh not ok: nothing is read", async () => {
  const w = await world();
  await w.open();
  w.clock.t += 10 * MIN;
  w.deps.ghStatus = async () => "signed-out";
  expect((await w.refresh().pass(signal())).kind).toBe("failed");
  expect(w.reads()).toEqual({ mine: 1, project: 1 });
});

test("the loop's reader is not the app's: it still sees what the app's reader kept and was asked", async () => {
  const w = await world();
  const loopDeps = {
    ...w.deps,
    reader: createReader(w.deps.cache, new Map(), {
      now: w.now,
      reuseMs: BOARD.pollMs,
      keep: { storage: w.storage, slots: KEPT_SLOTS },
    }),
  };
  // The loop's reader loads first, before anything is kept.
  expect(await loopDeps.reader.kept()).toEqual([]);
  await w.open();
  w.clock.t += 10 * MIN;
  expect(await w.refresh({ deps: () => loopDeps }).pass(signal())).toEqual({ kind: "ok" });
  expect(w.reads()).toEqual({ mine: 2, project: 2 });
});

test("on a host limited to some owners the loop reads the keys the app reads, so the app's next answer is the loop's reading", async () => {
  await boardSettings("BOARD_OWNERS=acme-co\n");
  const w = await world();
  await w.open();
  w.clock.t += 10 * MIN;
  expect(await w.refresh().pass(signal())).toEqual({ kind: "ok" });
  expect(w.reads()).toEqual({ mine: 2, project: 2 });
  // Read under another key (no owners), the loop's reading would be the app's miss.
  expect((await readMine(w.deps, { since: SINCE }, w.sources)).stale).toBe(false);
  expect((await readProject(w.deps, { project: PROJECT })).stale).toBe(false);
  expect(w.reads()).toEqual({ mine: 2, project: 2 });
});

test("the pipeline's kept reading is read again under the sources stored now; a key for sources changed since is not", async () => {
  const repo = "acme-co/acme-web";
  const w = await world({ pulls: { [repo]: [prNode({ number: 9, repo, title: "Nine" })] } });
  w.sources = { ...DEFAULT_BOARD_SOURCES, repos: [{ repo, prs: "all" }] };
  await readPulls(w.deps, w.sources);
  const pulls = () => w.gh.ops().filter((op) => op === "BoardPulls").length;
  expect(pulls()).toBe(1);
  w.clock.t += 10 * MIN;
  expect(await w.refresh().pass(signal())).toEqual({ kind: "ok" });
  expect(pulls()).toBe(2);
  // Saved repositories changed and no device has read them yet: the old key is left alone.
  w.sources = { ...w.sources, repos: [{ repo, prs: "mine" }] };
  w.clock.t += 10 * MIN;
  expect(await w.refresh().pass(signal())).toEqual({ kind: "ok" });
  expect(pulls()).toBe(2);
});

test("nothing kept, nothing read", async () => {
  const w = await world();
  expect(await w.refresh().pass(signal())).toEqual({ kind: "ok" });
  expect(w.gh.ops()).toEqual([]);
});

// Guards the fixture itself: the app's two opens leave exactly these slots.
test("the app's opens leave a reading in each slot", async () => {
  const w = await world();
  await w.open();
  expect((await w.deps.reader.kept()).map((entry) => entry.slot)).toEqual([
    "board:project:",
    "board:mine:",
  ]);
  const gh: BoardGh = w.gh;
  expect(gh.ops().slice(0, 1)).toEqual(["BoardMine"]);
});

// ---- back-off ----

const failing =
  (retryAt?: number): Refresher =>
  async () => ({
    ok: false,
    failure: {
      ok: false,
      reason: "failed",
      message: retryAt ? "API rate limit exceeded" : "HTTP 502: Bad Gateway",
      ...(retryAt ? { retryAt } : {}),
    },
  });
const good: Refresher = async () => ({ ok: true, value: null, stale: false });

/** The loop's sleeps over passes whose refresher is `next()`'s, each pass starting when the sleep before it ended. */
async function delaysOf(
  w: Awaited<ReturnType<typeof world>>,
  next: (pass: number) => Refresher,
  passes: number,
) {
  const controller = new AbortController();
  const delays: number[] = [];
  let pass = 0;
  const loop = w.refresh({
    refreshers: {
      "board:mine:": (input, key) => next(pass++)(input, key),
    },
    sleep: async (ms) => {
      delays.push(ms);
      w.clock.t += ms;
      if (delays.length === passes + 1) controller.abort();
    },
  });
  await loop.run(controller.signal);
  return delays;
}

test("a rate limit that resets in 20 minutes puts the next pass at the reset; a reset in 3 hours is capped at 1", async () => {
  const w = await world();
  await w.open();
  w.clock.t += 20 * MIN;
  expect(await delaysOf(w, () => failing(w.clock.t + 20 * MIN), 1)).toEqual([
    BOARD.refreshFirstMs,
    20 * MIN,
  ]);
  const w2 = await world();
  await w2.open();
  w2.clock.t += 20 * MIN;
  expect(await delaysOf(w2, () => failing(w2.clock.t + 3 * HOUR), 1)).toEqual([
    BOARD.refreshFirstMs,
    BOARD.refreshBackoffMaxMs,
  ]);
});

test("a reset sooner than the usual wait still waits the usual 5 minutes", async () => {
  const w = await world();
  await w.open();
  w.clock.t += 20 * MIN;
  expect(await delaysOf(w, () => failing(w.clock.t + 20_000), 1)).toEqual([
    BOARD.refreshFirstMs,
    BOARD.refreshMs,
  ]);
});

test("other failures wait 10, 20, 40, then 60 minutes, and a success resets", async () => {
  const w = await world();
  await w.open();
  w.clock.t += 20 * MIN;
  const delays = await delaysOf(w, (pass) => (pass === 6 ? good : failing()), 8);
  expect(delays).toEqual([
    BOARD.refreshFirstMs,
    10 * MIN,
    20 * MIN,
    40 * MIN,
    60 * MIN,
    60 * MIN,
    60 * MIN,
    BOARD.refreshMs,
    10 * MIN,
  ]);
});

test("a stale reading that carries the failure counts as one", async () => {
  const w = await world();
  await w.open();
  w.clock.t += 20 * MIN;
  const stale: Refresher = async () => ({
    ok: true,
    value: null,
    stale: true,
    failure: { ok: false, reason: "failed", message: "HTTP 502: Bad Gateway" },
  });
  expect(await delaysOf(w, () => stale, 1)).toEqual([BOARD.refreshFirstMs, 10 * MIN]);
});

test("a rate limit ends the pass: the slots after it are not read", async () => {
  const w = await world();
  await w.open();
  w.clock.t += 20 * MIN;
  const ran: string[] = [];
  const limited: Refresher = async () => {
    ran.push("mine");
    return (await failing(w.clock.t + 20 * MIN)({} as never, ""))!;
  };
  const project: Refresher = async () => {
    ran.push("project");
    return (await good({} as never, ""))!;
  };
  const result = await w
    .refresh({ refreshers: { "board:mine:": limited, "board:project:": project } })
    .pass(signal());
  expect(result).toMatchObject({ kind: "failed", retryAt: w.clock.t + 20 * MIN });
  expect(ran).toEqual(["mine"]);
});

test("any other failure does not end the pass: the next slot is still read", async () => {
  const w = await world();
  await w.open();
  w.clock.t += 20 * MIN;
  const ran: string[] = [];
  const bad: Refresher = async () => {
    ran.push("mine");
    return (await failing()({} as never, ""))!;
  };
  const project: Refresher = async () => {
    ran.push("project");
    return (await good({} as never, ""))!;
  };
  const result = await w
    .refresh({ refreshers: { "board:mine:": bad, "board:project:": project } })
    .pass(signal());
  expect(result.kind).toBe("failed");
  expect(ran).toEqual(["mine", "project"]);
});

test("gh not ok waits like any failure, and is reported once with the wait", async () => {
  const w = await world();
  await w.open();
  w.clock.t += 20 * MIN;
  w.deps.ghStatus = async () => "missing";
  const controller = new AbortController();
  const delays: number[] = [];
  const reports: string[] = [];
  await w
    .refresh({
      report: (message) => reports.push(message),
      sleep: async (ms) => {
        delays.push(ms);
        if (delays.length === 2) controller.abort();
      },
    })
    .run(controller.signal);
  expect(delays).toEqual([BOARD.refreshFirstMs, 10 * MIN]);
  expect(reports).toHaveLength(1);
  expect(reports[0]).toContain("10 min");
});
