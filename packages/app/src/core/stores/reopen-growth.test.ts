// Reopening a chat reads its newest page twice: the lease the open takes widens the tunnel's demand, the
// tunnel echoes a reset/resumed, and onFrame starts a second read that supersedes (aborts) the first. The
// echo read cannot be skipped (the daemon registers a subscription only after async folder checks, so a
// page can land before the stream starts); the superseded read is what can be saved, and its abort is
// never a failure. `missed` delivers events to the fake's own state only, as a stream that dropped them.
import { readyFixtureCore, sleep, until } from "../fixtures/test-helpers";
import { effect } from "nsh";
import { expect, test } from "nsh/test";
import { preloadEnvironment } from "../cache/preload";
import { memoryTailStorage } from "../cache/tail-storage";
import { createFixtureCore, fixtureIds, fixtureTransport, type FakeTransport } from "../fixtures";
import type { EventFrame } from "../transport";
import { RESIDENT_SESSIONS, type HostStore } from "./host-store";
import type { SessionTimeline } from "./session-timeline";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const PAGE = /\/session\/[^/]+\/message$/;

/** The fixture's running main chats (instant-switch.test.ts `RUNNING_ROOTS`). */
const RUNNING_ROOTS: string[] = [fixtureIds.working, fixtureIds.waitingRetry, fixtureIds.needsPermission, fixtureIds.needsAnswer, fixtureIds.longTimeline];

/** The fixture host as on a phone: kept pages and the idle preload (core.ts `preload`). */
async function phone() {
  const core = createFixtureCore({ offlineHost: false, now: NOW, tails: memoryTailStorage() });
  const host = core.host("local")!;
  host.startPreload({ ...preloadEnvironment, lastInteraction: () => -Infinity, reducedData: () => false });
  await until(() => host.phase() === "ready", "the host");
  return { core, host, fake: fixtureTransport(core) };
}

async function fixtureReady() {
  const { core, host } = await readyFixtureCore({ offlineHost: false }, "the host");
  return { core, host, fake: fixtureTransport(core) };
}

const pageReads = (fake: FakeTransport, id: string) =>
  fake.calls.filter((call) => call.method === "GET" && PAGE.test(call.path) && call.path.includes(id)).length;

/** The abort signals of a session's newest-page reads, in order. */
const pageSignals = (fake: FakeTransport, id: string) =>
  (fake.callSignals ?? []).filter((call) => call.method === "GET" && PAGE.test(call.path) && call.path.includes(id)).map((call) => call.signal);

/** Events the stream never delivered: the fake's own state takes them, no listener hears them. */
function missed(fake: FakeTransport, sessionID: string, name: string) {
  const heard = (fake as any).listeners;
  (fake as any).listeners = new Set();
  try {
    const at = { sessionID, assistantMessageID: `msg_missed_${name}` };
    fake.emit("session.step.started", { ...at, agent: "build", model: (fake as any).sessions.get(sessionID)?.model, started: Date.now() });
    fake.emit("session.text.started", at);
    fake.emit("session.text.ended", { ...at, text: `missed ${name}` });
    fake.emit("session.step.ended", { ...at, finish: "stop", cost: 0, tokens: { input: 1, output: 1 } });
  } finally {
    (fake as any).listeners = heard;
  }
}
const hasMissed = (timeline: SessionTimeline, name: string) => timeline.messages().some((message) => message.id === `msg_missed_${name}`);
const added = (id: string) => ({ discovery: false, folders: [] as string[], sessions: [id] });

async function served(host: Awaited<ReturnType<typeof fixtureReady>>["host"], id: string) {
  const timeline = host.openSession(id);
  await until(() => timeline.state() === "ready" && !timeline.reading(), "the open read");
  await sleep(30);
  return timeline;
}

async function evictLongChat(host: HostStore, fake: FakeTransport) {
  const settled = fake.timelines.get(fixtureIds.idle)!.messages;
  const neighbors = [fixtureIds.idle, fixtureIds.readyToReview, fixtureIds.failed, fixtureIds.done, fixtureIds.agedDone, fixtureIds.notes];
  expect(neighbors.length).toBe(RESIDENT_SESSIONS);
  for (const id of neighbors) {
    const entry = fake.timelines.get(id);
    fake.timelines.set(id, { info: fake.sessions.get(id), pending: entry?.pending ?? [], messages: settled });
    const recent = host.openSession(id);
    await until(() => recent.state() === "ready" && !recent.reading(), "a neighboring chat");
    recent.release();
  }
  expect(host.timeline(fixtureIds.longTimeline) === undefined).toBe(true);
}

test("reopening a long chat reads its newest page twice, the superseded read aborted, however often repeated", async () => {
  const { core, host, fake } = await phone();
  const id = fixtureIds.longTimeline;

  // The phone holds its running chats live; end every run and let a screen change drop the
  // held chats, so each release below closes the chat instead of leaving it held.
  await until(() => host.heldSessions().length === RUNNING_ROOTS.length, "the running chats held");
  await until(() => RUNNING_ROOTS.every((chat) => host.timeline(chat)?.state() === "ready"), "the held chats read");
  for (const chat of RUNNING_ROOTS) fake.emit("session.execution.succeeded", { sessionID: chat });
  const idle = host.openSession(fixtureIds.idle);
  await until(() => idle.state() === "ready", "the idle chat");
  idle.release();
  await until(() => host.heldSessions().length === 0, "the held chats let go");
  expect(host.timeline(id)).toBeUndefined();
  await sleep(50);

  const readsPerCycle: number[] = [];
  const firstAbortedPerCycle: boolean[] = [];
  const lastAbortedPerCycle: boolean[] = [];
  for (let cycle = 1; cycle <= 5; cycle++) {
    // Cold: a page kept for the chat would answer with a one-message check (chat-cache.test.ts).
    await host.tails!.drop([id]);
    const before = pageReads(fake, id);
    const beforeSignals = pageSignals(fake, id).length;
    // The open read stays in flight until the echo has superseded it.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const removeRoute = fake.addRoute(async (call, next) => {
      if (call.method === "GET" && PAGE.test(call.path) && call.path.includes(id)) await held;
      return next();
    });
    const timeline = host.openSession(id);
    await until(() => pageReads(fake, id) > before, "the open read");
    // The tunnel's resubscribe echo for the demand this open widened, sent while the open
    // read is in flight: it supersedes (and aborts) that read, then reads again.
    const echo: EventFrame =
      cycle % 2 === 1
        ? { type: "reset", reason: "reconnect" }
        : { type: "resumed", added: { discovery: false, folders: [], sessions: [id] } };
    fake.frame(echo);
    release();
    removeRoute();
    await until(() => timeline.state() === "ready" && !timeline.reading(), "the reopen settles");
    await sleep(30);
    expect(timeline.messages().length).toBeGreaterThan(0);
    expect(timeline.hasOlder()).toBe(true);
    expect(timeline.error()).toBeNull();
    readsPerCycle.push(pageReads(fake, id) - before);
    const signals = pageSignals(fake, id).slice(beforeSignals);
    firstAbortedPerCycle.push(signals[0]?.aborted ?? false);
    lastAbortedPerCycle.push(signals.at(-1)?.aborted ?? true);

    timeline.release();
    // Opening enough other chats evicts any resident copy, so the next reopen is cold.
    await evictLongChat(host, fake);
    expect(host.heldSessions()).toEqual([]);
  }
  // Two reads per reopen remain (the echo read is not skippable), flat across cycles, and
  // the superseded first read is canceled every time while the landed one never is.
  expect(readsPerCycle).toEqual([2, 2, 2, 2, 2]);
  expect(firstAbortedPerCycle).toEqual([true, true, true, true, true]);
  expect(lastAbortedPerCycle).toEqual([false, false, false, false, false]);
  core.dispose();
});

test("[abort] a superseded read's snapshot is never applied, and its abort is no failure", async () => {
  const { core, host, fake } = await fixtureReady();
  const id = fixtureIds.idle;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  let executed = false;
  let first = true;
  const beforeSignals = pageSignals(fake, id).length;
  fake.addRoute(async (call, next) => {
    if (!first || call.method !== "GET" || !PAGE.test(call.path) || !call.path.includes(id)) return undefined;
    first = false;
    const snapshot = await next(); // the daemon read the page: the snapshot
    executed = true;
    await gate; // its response is on the wire
    return snapshot;
  });
  const timeline = host.openSession(id);
  await until(() => executed, "the snapshot");
  missed(fake, id, "aborted");
  fake.frame({ type: "reset", reason: "reconnect" });
  open();
  await until(() => timeline.state() === "ready" && !timeline.reading(), "the superseding read");
  await sleep(50);
  // The landed page is the second read's (it holds the missed message); the aborted
  // snapshot's result never landed, and no error state came from the abort.
  expect(hasMissed(timeline, "aborted")).toBe(true);
  expect(timeline.error()).toBeNull();
  const signals = pageSignals(fake, id).slice(beforeSignals);
  expect(signals[0]?.aborted).toBe(true);
  expect(signals.at(-1)?.aborted).toBe(false);
  core.dispose();
});

// ---- guards: a genuine break reads again (pass before and after) ----

test("[guard] a lost stream's reset reads again", async () => {
  const { core, host, fake } = await fixtureReady();
  const timeline = await served(host, fixtureIds.idle);
  fake.frame({ type: "disconnected" });
  missed(fake, fixtureIds.idle, "down");
  fake.frame({ type: "reset", reason: "reconnect" });
  await until(() => hasMissed(timeline, "down"), "the catch-up");
  core.dispose();
});

for (const reason of ["overflow", "restart"] as const) {
  test(`[guard] ${reason} reset reads again on a quiet served timeline`, async () => {
    const { core, host, fake } = await fixtureReady();
    const timeline = await served(host, fixtureIds.idle);
    missed(fake, fixtureIds.idle, reason);
    fake.frame({ type: "reset", reason });
    await until(() => hasMissed(timeline, reason), "the read");
    core.dispose();
  });
}

test("[guard] a reset after an event applied since the load reads again", async () => {
  const { core, host, fake } = await fixtureReady();
  const timeline = await served(host, fixtureIds.idle);
  fake.emit("session.renamed", { sessionID: fixtureIds.idle, title: "renamed" });
  missed(fake, fixtureIds.idle, "afterevent");
  fake.frame({ type: "reset", reason: "reconnect" });
  await until(() => hasMissed(timeline, "afterevent"), "the read");
  core.dispose();
});

test("[guard] an open read that fails is superseded by the reset's read", async () => {
  const { core, host, fake } = await fixtureReady();
  const id = fixtureIds.idle;
  let first = true;
  fake.addRoute(async (call) => {
    if (!first || call.method !== "GET" || !PAGE.test(call.path) || !call.path.includes(id)) return undefined;
    first = false;
    await sleep(40);
    throw new Error("boom");
  });
  const timeline = host.openSession(id);
  await sleep(10);
  fake.frame({ type: "reset", reason: "reconnect" });
  await until(() => timeline.state() === "ready", "the reset's read");
  expect(pageReads(fake, id)).toBe(2);
  expect(timeline.error()).toBeNull();
  core.dispose();
});

// ---- the risk window: an echo whose stream missed events the page does not hold ----

test("[LOSS] reset reconnect with no disconnected before it (the daemon's replayed:false answer to a demand change) reads a quiet served timeline", async () => {
  const { core, host, fake } = await fixtureReady();
  const timeline = await served(host, fixtureIds.idle);
  // The subscription replaced another and its queue was dropped; the cursor was past the retained suffix.
  missed(fake, fixtureIds.idle, "reset");
  fake.frame({ type: "reset", reason: "reconnect" });
  await sleep(150);
  expect(hasMissed(timeline, "reset")).toBe(true);
  core.dispose();
});

test("[LOSS] a resumed naming the chat reads it again after its read landed (the response position follows the page)", async () => {
  const { core, host, fake } = await fixtureReady();
  const timeline = await served(host, fixtureIds.idle);
  // Daemon: the page was read, then the subscribe was admitted (async folder checks); events between are in neither.
  missed(fake, fixtureIds.idle, "resumed");
  fake.frame({ type: "resumed", added: added(fixtureIds.idle) });
  await sleep(150);
  expect(hasMissed(timeline, "resumed")).toBe(true);
  core.dispose();
});

for (const echo of ["resumed", "reset"] as const) {
  test(`[LOSS] a ${echo} echo while the open read is in flight: the page's snapshot predates the response`, async () => {
    const { core, host, fake } = await fixtureReady();
    const id = fixtureIds.idle;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    let executed = false;
    let first = true;
    fake.addRoute(async (call, next) => {
      if (!first || call.method !== "GET" || !PAGE.test(call.path) || !call.path.includes(id)) return undefined;
      first = false;
      const snapshot = await next(); // the daemon read the page: the snapshot
      executed = true;
      await gate; // its response is on the wire
      return snapshot;
    });
    const timeline = host.openSession(id);
    await until(() => executed, "the snapshot");
    missed(fake, id, `inflight${echo}`);
    fake.frame(echo === "resumed" ? { type: "resumed", added: added(id) } : { type: "reset", reason: "reconnect" });
    open();
    await until(() => timeline.state() === "ready", "the open read");
    await sleep(150);
    expect(hasMissed(timeline, `inflight${echo}`)).toBe(true);
    core.dispose();
  });
}

// ---- dispose ----

test("[dispose] a disposed timeline is empty, keeps no page and ignores events", async () => {
  const { core, host, fake } = await fixtureReady();
  const id = fixtureIds.idle;
  const timeline = await served(host, id);
  expect(timeline.messages().length).toBeGreaterThan(0);
  timeline.release();
  fake.emit("session.deleted", { sessionID: id });
  expect(host.timeline(id)).toBeUndefined();
  expect(timeline.messages()).toEqual([]);
  expect(timeline.cachedPage()).toBeNull();
  fake.emit("session.renamed", { sessionID: id, title: "late" });
  timeline.apply({ id: "evt_late", type: "session.text.started", data: { sessionID: id, assistantMessageID: "msg_late" }, created: Date.now() } as never);
  expect(timeline.messages()).toEqual([]);
  core.dispose();
});

test("[dispose] the saved page survives the release and a late flush", async () => {
  const storage = memoryTailStorage();
  const key = `opencode-tails:local:tail:${fixtureIds.idle}`;
  const { core, host } = await readyFixtureCore({ offlineHost: false, now: NOW, tails: storage }, "the host");
  const id = fixtureIds.idle;
  const timeline = await served(host, id);
  timeline.release();
  await until(() => storage.values.has(key), "the kept page");
  const kept = storage.values.get(key);
  expect(String(kept).length).toBeGreaterThan(200);
  // A late save for the disposed timeline (a lingering closure's `noteTailChange`) writes nothing.
  host.noteTailChange(timeline);
  await host.flushTails();
  await sleep(50);
  expect(storage.values.get(key)).toBe(kept);
  core.dispose();
});

test("[dispose] loadOlder on a removed timeline reads nothing", async () => {
  const { core, host, fake } = await fixtureReady();
  const id = fixtureIds.longTimeline;
  fake.emit("session.execution.succeeded", { sessionID: id });
  const timeline = await served(host, id);
  expect(timeline.hasOlder()).toBe(true);
  timeline.release();
  fake.emit("session.deleted", { sessionID: id });
  expect(host.timeline(id)).toBeUndefined();
  const before = pageReads(fake, id);
  await timeline.loadOlder();
  expect(pageReads(fake, id) - before).toBe(0);
  core.dispose();
});

test("[dispose] an observer's re-run during dispose does not rebuild the stream", async () => {
  const { core, host, fake } = await fixtureReady();
  const id = fixtureIds.idle;
  const timeline = await served(host, id);
  const seen: number[] = [];
  effect(() => void seen.push(timeline.stream().items.length));
  timeline.release();
  fake.emit("session.deleted", { sessionID: id });
  await until(() => seen.at(-1) === 0, "the observer to see an empty stream");
  expect(timeline.rows()).toEqual([]);
  expect((timeline as any).chat).toBeNull();
  expect((timeline as any).visible).toBeNull();
  core.dispose();
});
const SIDE = /\/session\/[^/]+\/(inbox|permission|form)$/;
const signalOf = (fake: FakeTransport, call: object) => fake.callSignals[fake.calls.indexOf(call as never)]?.signal;
function abortError() {
  const error = new Error("The call was aborted");
  error.name = "AbortError";
  return error;
}
/** The first read of each kind for `id` hangs until its signal aborts, then rejects as the tunnel's dispatch does. */
function hangFirst(fake: FakeTransport, id: string, kinds: RegExp[] = [PAGE]) {
  const seen = new Set<string>();
  const hung: { path: string; signal: AbortSignal | undefined }[] = [];
  fake.addRoute((call) => {
    if (call.method !== "GET" || !call.path.includes(id) || !kinds.some((kind) => kind.test(call.path)) || seen.has(call.path)) return undefined;
    seen.add(call.path);
    const signal = signalOf(fake, call);
    hung.push({ path: call.path, signal });
    return new Promise((_resolve, reject) => {
      if (signal?.aborted) reject(abortError());
      signal?.addEventListener("abort", () => reject(abortError()), { once: true });
    });
  });
  return hung;
}

test("[abort] the superseded read's abort never shows as an error, even for a moment", async () => {
  const { core, host, fake } = await fixtureReady();
  const id = fixtureIds.idle;
  const hung = hangFirst(fake, id, [PAGE, SIDE]);
  const timeline = host.openSession(id);
  const phases: string[] = [];
  effect(() => void phases.push(timeline.state()));
  await until(() => hung.length === 4, "the four first reads");
  fake.frame({ type: "reset", reason: "reconnect" });
  await until(() => timeline.state() === "ready" && !timeline.reading(), "the superseding read");
  expect(phases).not.toContain("error");
  expect(timeline.error()).toBeNull();
  core.dispose();
});

test("[abort] events that arrive while the superseding read is in flight are replayed on its page", async () => {
  const { core, host, fake } = await fixtureReady();
  const id = fixtureIds.idle;
  const hung = hangFirst(fake, id);
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  let snapshotted = false;
  fake.addRoute(async (call, next) => {
    if (snapshotted || call.method !== "GET" || !PAGE.test(call.path) || !call.path.includes(id) || !hung[0]?.signal?.aborted) return undefined;
    snapshotted = true;
    const snapshot = await next();
    await gate;
    return snapshot;
  });
  const timeline = host.openSession(id);
  await until(() => hung.length === 1, "the first read");
  fake.frame({ type: "reset", reason: "reconnect" });
  await until(() => snapshotted, "the second read's snapshot");
  await sleep(30); // the aborted read's rejection has run its handlers
  const at = { sessionID: id, assistantMessageID: "msg_during" };
  fake.emit("session.step.started", { ...at, agent: "build", model: (fake as any).sessions.get(id)?.model, started: Date.now() });
  fake.emit("session.text.started", at);
  fake.emit("session.text.ended", { ...at, text: "during" });
  open();
  await until(() => timeline.state() === "ready" && !timeline.reading(), "the superseding read");
  expect(timeline.messages().some((message) => message.id === "msg_during")).toBe(true);
  core.dispose();
});
