// Phone chat switching: a chat left while it runs stays live (every platform), a phone keeps its
// newest running root chats live, at most six together, and opening a phone's sidebar reads the
// stored pages of its newest chats into memory, so a switch to one shows its rows as it opens. A
// chat no screen shows keeps its newest page (from its reading place, about 512 KB at most).
import { readyFixtureCore, sleep, until } from "../fixtures/test-helpers";
import { afterEach, expect, test } from "nsh/test";
import { preloadEnvironment, WARM_CHARS } from "../cache/preload";
import { isSettledPage } from "../cache/tail-store";
import { memoryTailStorage } from "../cache/tail-storage";
import type { Core } from "../core";
import { createFixtureCore, FakeCallError, fixtureIds, fixtureLink, fixtureTransport, disposeFixtureCores } from "../fixtures";
import { LINGERING_SESSIONS } from "./chat-holds";
import type { HostStore } from "./host-store";
import { AWAY_CHARS, MESSAGE_PAGE_SIZE, type SessionTimeline } from "./session-timeline";
import type { MessageInfo, SessionInfo } from "../types";

afterEach(disposeFixtureCores);

const NOW = Date.parse("2026-12-01T12:00:00Z");
const PAGE = /\/session\/[^/]+\/message$/;

/** The fixture's running main chats (fixture data.ts `active`, without the subagent). */
const RUNNING_ROOTS: string[] = [fixtureIds.working, fixtureIds.waitingRetry, fixtureIds.needsPermission, fixtureIds.needsAnswer, fixtureIds.longTimeline];

/** The fixture host as on a phone: kept pages and the idle preload (core.ts `preload`). */
async function phone(options: { reduced?: () => boolean; storage?: ReturnType<typeof memoryTailStorage>; before?: (core: Core) => void } = {}) {
  const core = createFixtureCore({ offlineHost: false, now: NOW, tails: options.storage ?? memoryTailStorage() });
  options.before?.(core);
  const host = core.host("local")!;
  host.startPreload({ ...preloadEnvironment, lastInteraction: () => -Infinity, reducedData: options.reduced ?? (() => false) });
  await until(() => host.phase() === "ready", "the host");
  return { core, host, fake: fixtureTransport(core) };
}

const start = (core: Core, sessionID: string) => fixtureTransport(core).emit("session.execution.started", { sessionID });
const end = (core: Core, sessionID: string) => fixtureTransport(core).emit("session.execution.succeeded", { sessionID });
const pageReads = (core: Core, sessionID: string) =>
  fixtureTransport(core).calls.filter((call) => PAGE.test(call.path) && call.path.includes(sessionID)).length;

test("a chat left while it runs stays live until the first change of the screens after its run ends", async () => {
  // No preload: the desktop, where only chats left while running stay.
  const { core, host } = await readyFixtureCore({ offlineHost: false, now: NOW }, "the host");
  const running = host.openSession(fixtureIds.working);
  await until(() => running.state() === "ready", "the running chat");
  running.release();
  // Its events are the only copy of its reply so far: the timeline stays open, with its rows.
  expect(host.chats.heldSessions()).toEqual([fixtureIds.working]);
  expect(host.timeline(fixtureIds.working)?.messages().length).toBeGreaterThan(0);

  // A chat left while idle stays resident (its newest page):
  // returning keeps its rows instead of re-reading from the newest page.
  const idle = host.openSession(fixtureIds.idle);
  await until(() => idle.state() === "ready", "the idle chat");
  idle.release();
  await sleep(10);
  expect(host.timeline(fixtureIds.idle)?.messages().length).toBe(idle.messages().length);

  // The run ends: the chat stays until the screens change, then closes.
  end(core, fixtureIds.working);
  await sleep(10);
  expect(host.chats.heldSessions()).toEqual([fixtureIds.working]);
  const next = host.openSession(fixtureIds.idle);
  await sleep(10);
  expect(host.chats.heldSessions()).toEqual([]);
  expect(host.timeline(fixtureIds.working)).toBeUndefined();
  next.release();
});

test("a screen that opens a held chat takes it back with its rows, without a second read", async () => {
  const { core, host } = await readyFixtureCore({ offlineHost: false, now: NOW }, "the host");
  const first = host.openSession(fixtureIds.working);
  await until(() => first.state() === "ready", "the chat");
  await sleep(20);
  first.release();
  const before = pageReads(core, fixtureIds.working);
  const again = host.openSession(fixtureIds.working);
  expect(again).toBe(first);
  expect(again.messages().length).toBeGreaterThan(0);
  await sleep(20);
  expect(host.chats.heldSessions()).toEqual([]);
  expect(pageReads(core, fixtureIds.working)).toBe(before);
  // Left again while it still runs, it is held again.
  again.release();
  expect(host.chats.heldSessions()).toEqual([fixtureIds.working]);
});

test("at most six chats left while they run stay live, and the oldest leaves first", async () => {
  const { core, host } = await readyFixtureCore({ offlineHost: false, now: NOW }, "the host");
  start(core, fixtureIds.idle);
  start(core, fixtureIds.done);
  const running = [...RUNNING_ROOTS, fixtureIds.idle, fixtureIds.done];
  expect(running).toHaveLength(LINGERING_SESSIONS + 1);
  for (const id of running) {
    const timeline = host.openSession(id);
    await until(() => timeline.state() === "ready", id);
    timeline.release();
  }
  await sleep(10);
  // Leaving the seventh while it runs pushes out the first.
  expect(host.chats.heldSessions()).toEqual(running.slice(1));
  expect(host.timeline(running[0]!)).toBeUndefined();
});

test("a phone keeps its running root chats live, never subagents, at most six", async () => {
  const { core, host } = await phone();
  await until(() => host.chats.heldSessions().length === RUNNING_ROOTS.length, "the running chats held");
  expect([...host.chats.heldSessions()].sort()).toEqual([...RUNNING_ROOTS].sort());
  expect(host.chats.heldSessions()).not.toContain(fixtureIds.childRunning);
  // Each reads its newest page, so a switch to it shows its rows at once.
  await until(() => RUNNING_ROOTS.every((id) => host.timeline(id)?.state() === "ready"), "the held chats read");
  const withRows = [fixtureIds.working, fixtureIds.waitingRetry, fixtureIds.longTimeline];
  expect(withRows.map((id) => host.showsAtOnce(id))).toEqual([true, true, true]);

  // A chat that starts running joins (its run moves it to the top of the sidebar); beyond six the
  // oldest held leaves.
  start(core, fixtureIds.idle);
  await until(() => host.chats.heldSessions().includes(fixtureIds.idle), "the chat that started");
  expect(host.chats.heldSessions()).toHaveLength(LINGERING_SESSIONS);
  start(core, fixtureIds.done);
  await until(() => host.chats.heldSessions().includes(fixtureIds.done), "the second chat that started");
  expect(host.chats.heldSessions()).toHaveLength(LINGERING_SESSIONS);
  expect(host.chats.heldSessions()).toContain(fixtureIds.idle);
  // The six newest running, which a change of the screens keeps as they are: the chat that ran
  // longest ago left.
  const newest = [...RUNNING_ROOTS, fixtureIds.idle, fixtureIds.done]
    .sort((left, right) => host.session(right)!.time.updated - host.session(left)!.time.updated)
    .slice(0, LINGERING_SESSIONS);
  expect([...host.chats.heldSessions()].sort()).toEqual([...newest].sort());
  host.openSession(fixtureIds.readyToReview).release();
  await sleep(20);
  expect([...host.chats.heldSessions()].sort()).toEqual([...newest].sort());
});

test("a phone under Low Data Mode or Data Saver keeps no running chat live until it is off", async () => {
  let reduced = true;
  const { core, host } = await phone({ reduced: () => reduced });
  await sleep(50);
  expect(host.chats.heldSessions()).toEqual([]);
  // A chat left while it runs still stays, as everywhere.
  const left = host.openSession(fixtureIds.working);
  await until(() => left.state() === "ready", "the chat");
  left.release();
  expect(host.chats.heldSessions()).toEqual([fixtureIds.working]);
  reduced = false;
  start(core, fixtureIds.idle);
  await until(() => host.chats.heldSessions().length === RUNNING_ROOTS.length + 1, "the running chats held");
});

test("a held chat whose read fails is let go, and not held again until its run ends", async () => {
  let fail = true;
  const { core, host } = await phone({
    before: (core) =>
      void fixtureTransport(core).addRoute((call) => {
        if (fail && PAGE.test(call.path) && call.path.includes(fixtureIds.working)) throw new FakeCallError(500, { message: "Read refused" });
        return undefined;
      }),
  });
  await until(() => host.chats.heldSessions().length === RUNNING_ROOTS.length - 1, "the others held");
  await sleep(50);
  expect(host.chats.heldSessions()).not.toContain(fixtureIds.working);
  expect(host.timeline(fixtureIds.working)).toBeUndefined();
  fail = false;
  // Another chat starting looks at the running chats again: the refused one stays out.
  start(core, fixtureIds.idle);
  await until(() => host.chats.heldSessions().includes(fixtureIds.idle), "the chat that started");
  expect(host.chats.heldSessions()).not.toContain(fixtureIds.working);
  // Its run ends and a new one starts: it is held again.
  end(core, fixtureIds.working);
  await sleep(10);
  start(core, fixtureIds.working);
  await until(() => host.chats.heldSessions().includes(fixtureIds.working), "the chat held again");
});

test("a chat that starts running while the host is away is held once it is back", async () => {
  const { core, host } = await phone();
  await until(() => host.chats.heldSessions().length === RUNNING_ROOTS.length, "the running chats held");
  fixtureLink(core).setStatus("offline");
  start(core, fixtureIds.idle);
  await sleep(20);
  expect(host.chats.heldSessions()).not.toContain(fixtureIds.idle);
  // Statuses are unknown while it is away: nothing held leaves.
  expect(host.chats.heldSessions()).toHaveLength(RUNNING_ROOTS.length);
  fixtureLink(core).setStatus("online");
  await until(() => host.chats.heldSessions().includes(fixtureIds.idle), "the chat that started meanwhile");
});

/** Opens the idle chat once, so its page is kept, and closes the app. */
async function keepIdleChat(storage: ReturnType<typeof memoryTailStorage>) {
  const { core, host } = await readyFixtureCore({ offlineHost: false, now: NOW, tails: storage }, "the host");
  const timeline = host.openSession(fixtureIds.idle);
  await until(() => timeline.state() === "ready", "the chat");
  timeline.release();
  await until(() => storage.values.has(`opencode-tails:local:tail:${fixtureIds.idle}`), "the kept page");
  core.dispose();
}

test("opening the sidebar reads the newest chats' kept pages into memory: a switch shows its rows as it opens", async () => {
  const storage = memoryTailStorage();
  await keepIdleChat(storage);

  // Without the sidebar's pull the page is read at the switch, after the screen's first frame.
  const cold = await phone({ storage });
  await sleep(20);
  expect(cold.host.showsAtOnce(fixtureIds.idle)).toBe(true);
  const late = cold.host.openSession(fixtureIds.idle);
  expect(late.messages()).toHaveLength(0);
  await until(() => late.messages().length > 0, "the kept page");
  late.release();
  cold.core.dispose();

  const { core, host, fake } = await phone({ storage });
  await sleep(20);
  host.pullRoots();
  await sleep(20);
  // The host's read is held: the rows are the kept page, there as the timeline opens.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  fake.addRoute(async (call) => {
    if (PAGE.test(call.path)) await held;
    return undefined;
  });
  expect(host.showsAtOnce(fixtureIds.idle)).toBe(true);
  const timeline = host.openSession(fixtureIds.idle);
  expect(timeline.messages().length).toBeGreaterThan(0);
  expect(timeline.state()).toBe("loading");
  release();
  await until(() => timeline.state() === "ready", "the host's read");
  timeline.release();
});

test("a running chat no one holds, or one never kept, does not show rows at once", async () => {
  const { core, host } = await readyFixtureCore({ offlineHost: false, now: NOW, tails: memoryTailStorage() }, "the host");
  expect(host.showsAtOnce(fixtureIds.working)).toBe(false);
  expect(host.showsAtOnce(fixtureIds.readyToReview)).toBe(false);
  const open = host.openSession(fixtureIds.readyToReview);
  await until(() => open.state() === "ready", "the chat");
  expect(host.showsAtOnce(fixtureIds.readyToReview)).toBe(true);
  open.release();
});

test("a kept page shows only when it ends at a finished reply", () => {
  const at = { created: NOW };
  const user = { id: "msg_1", sessionID: "s", type: "user", time: at, text: "Hi" } as unknown as MessageInfo;
  const reply = (completed?: number) =>
    ({ id: "msg_2", sessionID: "s", type: "assistant", time: { ...at, completed }, content: [] }) as unknown as MessageInfo;
  const idle = { id: "msg_3", sessionID: "s", type: "idle", outcome: "succeeded", time: at } as unknown as MessageInfo;
  const compacting = { id: "msg_4", sessionID: "s", type: "compaction", status: "running", summary: "", time: at } as unknown as MessageInfo;
  expect(isSettledPage([user])).toBe(true);
  expect(isSettledPage([user, reply(NOW)])).toBe(true);
  expect(isSettledPage([user, reply()])).toBe(false);
  expect(isSettledPage([user, reply(), idle])).toBe(true);
  expect(isSettledPage([user, reply(NOW), idle, compacting])).toBe(false);
  expect(isSettledPage([user, reply(NOW), compacting, idle])).toBe(true);
});

/** An idle chat on the fixture host: `turns` settled turns (prompt, reply, idle), each reply `output` characters long. */
function settledChat(core: Core, sessionID: string, turns: number, output = 40): string[] {
  const fake = fixtureTransport(core);
  const base = fake.sessions.get(fixtureIds.idle)!;
  const info: SessionInfo = { ...base, id: sessionID, title: sessionID, time: { ...base.time, created: NOW - 3_600_000 } };
  let n = 0;
  const id = () => `msg_${sessionID.slice(4)}${String(++n).padStart(6, "0")}`;
  const messages: MessageInfo[] = [];
  for (let turn = 0; turn < turns; turn++) {
    const at = NOW - 3_600_000 + turn * 60_000;
    messages.push({ id: id(), type: "user", text: `Turn ${turn}`, time: { created: at } } as MessageInfo);
    messages.push(assistantReply(id(), at + 1000, "x".repeat(output)));
    messages.push({ id: id(), type: "idle", outcome: "succeeded", time: { created: at + 5000 } } as MessageInfo);
  }
  fake.sessions.set(sessionID, info);
  fake.timelines.set(sessionID, { messages, pending: [], info });
  return messages.map((message) => message.id);
}

function assistantReply(id: string, at: number, text: string, completed = true): MessageInfo {
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { providerID: "anthropic", modelID: "claude-sonnet-5-5" },
    content: [{ type: "text", text }],
    cost: 0,
    tokens: { input: 1, output: 1 },
    time: { created: at, ...(completed ? { completed: at + 1000 } : {}) },
    ...(completed ? { finish: "stop" } : {}),
  } as unknown as MessageInfo;
}

const idsOf = (timeline: SessionTimeline) => timeline.messages().map((message) => message.id);
const charsOf = (messages: readonly MessageInfo[]) => messages.reduce((sum, message) => sum + JSON.stringify(message).length, 0);

/** Opens the chat and pages it back to its start. */
async function pagedToStart(host: HostStore, sessionID: string) {
  const timeline = host.openSession(sessionID);
  await until(() => timeline.state() === "ready", sessionID);
  await toStart(timeline);
  return timeline;
}

async function toStart(timeline: SessionTimeline) {
  for (let rounds = 0; rounds < 30 && timeline.hasOlder(); rounds++) await timeline.loadOlder();
  expect(timeline.hasOlder()).toBe(false);
}

test("a chat left with no screen keeps its newest page: it reopens without a read and pages back without a gap", async () => {
  const { core, host } = await readyFixtureCore({ offlineHost: false, now: NOW }, "the host");
  const all = settledChat(core, "ses_away_long", 40);
  const first = await pagedToStart(host, "ses_away_long");
  expect(idsOf(first)).toEqual(all);
  const epoch = first.historyEpoch();
  first.release();
  await sleep(10);
  // Resident, with its newest page only; Find and the prompt index keep their history (the epoch holds).
  expect(idsOf(first)).toEqual(all.slice(-MESSAGE_PAGE_SIZE));
  expect(first.historyEpoch()).toBe(epoch);

  const readsBefore = pageReads(core, "ses_away_long");
  const second = host.openSession("ses_away_long");
  expect(second).toBe(first);
  expect(idsOf(second)).toEqual(all.slice(-MESSAGE_PAGE_SIZE));
  expect(second.hasOlder()).toBe(true);
  expect(pageReads(core, "ses_away_long")).toBe(readsBefore);
  // Scrolling back reads the older history again, from the newest page's start (its paging is rebuilt there).
  await toStart(second);
  expect(idsOf(second)).toEqual(all);
  second.release();
});

test("a chat left read in its older history keeps it from a page above there down, and reopens there without a read", async () => {
  const { core, host } = await readyFixtureCore({ offlineHost: false, now: NOW }, "the host");
  const all = settledChat(core, "ses_away_read", 40);
  const first = await pagedToStart(host, "ses_away_read");
  // The screen names its reading place as it leaves (agent-stream-view.tsx).
  first.keepReadingFrom(all[50]!);
  first.release();
  await sleep(10);
  expect(idsOf(first)).toEqual(all.slice(50 - MESSAGE_PAGE_SIZE));

  const readsBefore = pageReads(core, "ses_away_read");
  const second = host.openSession("ses_away_read");
  expect(second).toBe(first);
  expect(idsOf(second)).toEqual(all.slice(50 - MESSAGE_PAGE_SIZE));
  expect(pageReads(core, "ses_away_read")).toBe(readsBefore);
  // Left at its newest messages, it keeps its newest page.
  second.keepReadingFrom(null);
  second.release();
  await sleep(10);
  expect(idsOf(second)).toEqual(all.slice(-MESSAGE_PAGE_SIZE));
});

test("a chat left with no screen keeps at most about 512 KB of messages, but always its newest one and a running turn whole", async () => {
  const { core, host } = await readyFixtureCore({ offlineHost: false, now: NOW }, "the host");
  // Replies of 100 KB: its newest page would hold about 700 KB.
  const all = settledChat(core, "ses_away_big", 30, 100_000);
  const big = await pagedToStart(host, "ses_away_big");
  const messages = big.messages();
  big.release();
  await sleep(10);
  const kept = big.messages();
  expect(kept.length).toBeLessThan(MESSAGE_PAGE_SIZE);
  expect(idsOf(big)).toEqual(all.slice(-kept.length));
  expect(charsOf(kept)).toBeLessThanOrEqual(AWAY_CHARS);
  expect(charsOf(messages.slice(-kept.length - 1))).toBeGreaterThan(AWAY_CHARS);

  // A newest message past the cap alone is kept.
  const fake = fixtureTransport(core);
  const last = settledChat(core, "ses_away_last", 5);
  const lastReply = assistantReply("msg_away_last_big", NOW, "x".repeat(AWAY_CHARS));
  fake.timelines.set("ses_away_last", { ...fake.timelines.get("ses_away_last")!, messages: [...fake.timelines.get("ses_away_last")!.messages, lastReply] });
  const one = await pagedToStart(host, "ses_away_last");
  expect(idsOf(one)).toEqual([...last, lastReply.id]);
  one.release();
  await sleep(10);
  expect(idsOf(one)).toEqual([lastReply.id]);

  // A chat left while it runs keeps its running turn from its prompt, past the cap.
  const done = settledChat(core, "ses_away_run", 10);
  const running = [
    { id: "msg_away_run_prompt", type: "user", text: "Run it all", time: { created: NOW } } as MessageInfo,
    assistantReply("msg_away_run_a", NOW + 1000, "x".repeat(200_000)),
    assistantReply("msg_away_run_b", NOW + 2000, "x".repeat(200_000)),
    assistantReply("msg_away_run_c", NOW + 3000, "x".repeat(200_000), false),
  ];
  fake.timelines.set("ses_away_run", { ...fake.timelines.get("ses_away_run")!, messages: [...fake.timelines.get("ses_away_run")!.messages, ...running] });
  start(core, "ses_away_run");
  const run = await pagedToStart(host, "ses_away_run");
  expect(idsOf(run)).toEqual([...done, ...running.map((message) => message.id)]);
  run.release();
  await sleep(10);
  expect(host.chats.heldSessions()).toContain("ses_away_run");
  expect(idsOf(run)).toEqual(running.map((message) => message.id));
});
test("the pages read into memory take at most WARM_CHARS together, newest first, and leave when a chat opens", async () => {
  const storage = memoryTailStorage();
  // The fixture's settled chats that have messages (the running ones are held live, not warmed).
  const ids = [fixtureIds.idle, fixtureIds.readyToReview, fixtureIds.failed];
  const first = await readyFixtureCore({ offlineHost: false, now: NOW, tails: storage }, "the host");
  for (const id of ids) {
    const timeline = first.host.openSession(id);
    await until(() => timeline.state() === "ready", id);
    timeline.release();
    // Saved now: the saves of a chat's page are otherwise spaced out.
    await first.host.saved.flushTails();
    await until(() => storage.values.has(`opencode-tails:local:tail:${id}`), `the kept page of ${id}`);
  }
  first.core.dispose();
  // As if each page were 3 MiB (the index's character counts are what the bound reads).
  const indexKey = "opencode-tails:local:index";
  const index = JSON.parse(storage.values.get(indexKey)!);
  const PAGE_CHARS = 3 * 1024 * 1024;
  for (const id of ids) index.entries[id].chars = PAGE_CHARS;
  storage.values.set(indexKey, JSON.stringify(index));

  const { core, host } = await phone({ storage });
  await sleep(20);
  host.chats.warmStored(ids);
  await sleep(60);
  const updated = (id: string) => host.session(id)!.time.updated;
  const fit = Math.floor(WARM_CHARS / PAGE_CHARS);
  expect(fit).toBeLessThan(ids.length);
  // The newest chats first: the rest are read at their switch.
  const taken = ids.filter((id) => host.chats.takeWarmed(id, updated(id)) !== null);
  expect(taken).toEqual(ids.slice(0, fit));
  // A later call with the older chats only warms what fits again.
  host.chats.warmStored(ids.slice(fit));
  await sleep(60);
  expect(ids.slice(fit).filter((id) => host.chats.takeWarmed(id, updated(id)) !== null)).toEqual(ids.slice(fit, fit + fit));
});
