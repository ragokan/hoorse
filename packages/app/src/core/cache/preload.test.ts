// The phone preload on a manual clock, then on the fixture
// host: the newest main chats' pages, never subagents or a running chat.
import { describe, expect, test } from "nsh/test";
import { ApiError, type Page } from "../api";
import { createFixtureCore, fixtureIds, fixtureTransport } from "../fixtures";
import type { MessageInfo, SessionInfo } from "../types";
import {
  createRootPreload,
  PRELOAD_CHANGE_MS,
  PRELOAD_QUIET_MS,
  PRELOAD_ROOTS,
  preloadEnvironment,
  PULL_MS,
  PULL_ROOTS,
  type PreloadEnvironment,
  type PreloadTarget,
} from "./preload";
import { until } from "../fixtures/test-helpers";
import { memoryTailStorage } from "./tail-storage";
import { createTailStore, TAIL_ENTRIES } from "./tail-store";

// A manual clock: timers run when `advance` passes them, idle turns when `frame` runs.
function environment() {
  let now = 10_000;
  let touched = -Infinity;
  let reduced = false;
  const reducedListeners = new Set<() => void>();
  const timers = new Map<number, { at: number; run: () => void }>();
  const idle = new Set<() => void>();
  const touches = new Set<() => void>();
  let next = 0;
  const env: PreloadEnvironment = {
    now: () => now,
    setTimeout(run, delay) {
      const id = ++next;
      timers.set(id, { at: now + delay, run });
      return id;
    },
    clearTimeout: (id) => void timers.delete(id as number),
    lastInteraction: () => touched,
    onInteraction(listener) {
      touches.add(listener);
      return () => touches.delete(listener);
    },
    reducedData: () => reduced,
    onReducedDataChange: (listener: () => void) => {
      reducedListeners.add(listener);
      return () => void reducedListeners.delete(listener);
    },
    whenIdle(run) {
      idle.add(run);
      return () => idle.delete(run);
    },
  };
  return {
    env,
    timers: () => timers.size,
    touch() {
      touched = now;
      touches.forEach((listener) => listener());
    },
    setReduced: (value: boolean) => {
      reduced = value;
      for (const listener of [...reducedListeners]) listener();
    },
    async frame() {
      const runs = [...idle];
      idle.clear();
      runs.forEach((run) => run());
      await flush();
    },
    async advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((left, right) => left[1].at - right[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
        await flush();
      }
      now = until;
      await flush();
    },
  };
}
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function root(id: string, updated: number): SessionInfo {
  return { id, projectID: "p", time: { created: 1, updated }, location: { directory: "/p" }, tokens: {} } as unknown as SessionInfo;
}

// A host listing root chats, newest first, that answers each read when the test says so.
function host(roots: SessionInfo[]) {
  const listeners = new Set<() => void>();
  const readStarts = new Set<() => void>();
  const signals: AbortSignal[] = [];
  const stored = new Map<string, number>();
  const running = new Set<string>();
  const reads: string[] = [];
  const pending = new Map<string, { resolve: (page: Page<MessageInfo>) => void; reject: (error: unknown) => void }>();
  const state = { ready: true, busy: false, keeps: true, roots };
  const preloadHost: Parameters<typeof createRootPreload>[0] = {
    targets: (limit) =>
      [...state.roots]
        .sort((left, right) => right.time.updated - left.time.updated)
        .slice(0, limit)
        .map((info): PreloadTarget => ({ info, running: running.has(info.id), stored: stored.get(info.id) })),
    ready: () => state.ready,
    busy: () => state.busy,
    read(sessionID, _limit, signal) {
      reads.push(sessionID);
      signals.push(signal);
      return new Promise<Page<MessageInfo>>((resolve, reject) => {
        pending.set(sessionID, { resolve, reject });
        signal.addEventListener("abort", () => {
          pending.delete(sessionID);
          reject(signal.reason);
        });
      });
    },
    keep(info) {
      if (!state.keeps) return false;
      stored.set(info.id, info.time.updated);
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onRead(listener) {
      readStarts.add(listener);
      return () => readStarts.delete(listener);
    },
  };
  return {
    preloadHost,
    state,
    reads,
    signals,
    stored,
    running,
    /** The host starts a read for what is on screen. */
    async startRead() {
      state.busy = true;
      readStarts.forEach((listener) => listener());
      await flush();
    },
    notify: async () => {
      listeners.forEach((listener) => listener());
      await flush();
    },
    async answer(id: string) {
      pending.get(id)!.resolve({ data: [], cursor: {} } as unknown as Page<MessageInfo>);
      pending.delete(id);
      await flush();
    },
    async fail(id: string, error: unknown) {
      pending.get(id)!.reject(error);
      pending.delete(id);
      await flush();
    },
  };
}

const disposers: (() => void)[] = [];
async function start(roots: SessionInfo[]) {
  disposers.splice(0).forEach((dispose) => dispose());
  const clock = environment();
  const target = host(roots);
  const preload = createRootPreload(target.preloadHost, clock.env);
  disposers.push(preload.dispose);
  await flush();
  return { clock, target, preload };
}

// Root chats r0 (oldest) to r<count - 1>, each with a page the preload kept, then each changed.
async function startChanged(count: number) {
  const roots = Array.from({ length: count }, (_, index) => root(`r${index}`, index + 1));
  const started = await start(roots);
  const { clock, target } = started;
  for (let read = 0; read < count; read++) {
    await clock.frame();
    await target.answer(target.reads.at(-1)!);
  }
  target.reads.length = 0;
  target.signals.length = 0;
  target.state.roots = roots.map((info) => root(info.id, info.time.updated + 100));
  await target.notify();
  return started;
}
const cut = (code: string) => Object.assign(new Error("Host binding changed"), { code });

describe("root chat preload", () => {
  test("reads every root chat without a page, newest first and one at a time, on idle turns", async () => {
    const { clock, target } = await start([root("old", 1), root("new", 3), root("mid", 2)]);
    expect(target.reads).toEqual([]);
    await clock.frame();
    expect(target.reads).toEqual(["new"]);
    // One at a time: the next waits for this read.
    await clock.frame();
    expect(target.reads).toEqual(["new"]);
    await target.answer("new");
    await clock.frame();
    await target.answer("mid");
    await clock.frame();
    await target.answer("old");
    await clock.frame();
    expect(target.reads).toEqual(["new", "mid", "old"]);
    expect([...target.stored.keys()]).toEqual(["new", "mid", "old"]);
  });

  test("keeps at most the newest twenty of 40 root chats", async () => {
    const roots = Array.from({ length: 40 }, (_, index) => root(`r${index}`, index));
    const { clock, target } = await start(roots);
    for (let read = 0; read < 40; read++) {
      await clock.frame();
      const id = target.reads.at(-1);
      if (id && !target.stored.has(id)) await target.answer(id);
    }
    expect(target.reads).toHaveLength(PRELOAD_ROOTS);
    expect(target.reads).not.toContain("r0");
  });

  test("waits until touches and the host's own reads have been quiet", async () => {
    const { clock, target } = await start([]);
    target.state.roots = [root("a", 1)];
    clock.touch();
    await target.notify();
    await clock.frame();
    expect(target.reads).toEqual([]);
    await clock.advance(PRELOAD_QUIET_MS - 1);
    await clock.frame();
    expect(target.reads).toEqual([]);
    // The host started a read of its own: the quiet starts again from it.
    target.state.busy = true;
    await clock.advance(1);
    await clock.frame();
    expect(target.reads).toEqual([]);
    target.state.busy = false;
    await clock.advance(PRELOAD_QUIET_MS);
    await clock.frame();
    expect(target.reads).toEqual(["a"]);
  });

  test("reads a root chat again two seconds after its latest change", async () => {
    const { clock, target } = await start([root("a", 1)]);
    await clock.frame();
    await target.answer("a");
    target.state.roots = [root("a", 2)];
    await target.notify();
    await clock.advance(PRELOAD_CHANGE_MS - 500);
    // It changed again: the read waits from this change.
    target.state.roots = [root("a", 3)];
    await target.notify();
    await clock.advance(PRELOAD_CHANGE_MS - 1);
    await clock.frame();
    expect(target.reads).toEqual(["a"]);
    await clock.advance(1);
    await clock.frame();
    expect(target.reads).toEqual(["a", "a"]);
    await target.answer("a");
    expect(target.stored.get("a")).toBe(3);
  });

  test("reads a running chat only once its run has ended", async () => {
    const { clock, target } = await start([root("a", 1)]);
    target.running.add("a");
    await target.notify();
    await clock.advance(60_000);
    await clock.frame();
    expect(target.reads).toEqual([]);
    target.running.delete("a");
    target.state.roots = [root("a", 2)];
    await target.notify();
    await clock.advance(PRELOAD_CHANGE_MS);
    await clock.frame();
    expect(target.reads).toEqual(["a"]);
  });

  test("reads nothing under Low Data Mode or Data Saver, and starts once it is off", async () => {
    const { clock, target } = await start([]);
    clock.setReduced(true);
    target.state.roots = [root("a", 1)];
    await target.notify();
    await clock.advance(60_000);
    await clock.frame();
    expect(target.reads).toEqual([]);
    clock.setReduced(false);
    await clock.advance(30_000);
    await clock.frame();
    expect(target.reads).toEqual(["a"]);
  });

  test("a constrained phone sets no 30 s check, and reads start once the quiet time passes after Low Data Mode is off", async () => {
    const { clock, target } = await start([]);
    clock.setReduced(true);
    target.state.roots = [root("a", 1)];
    await target.notify();
    await clock.frame();
    expect(clock.timers()).toBe(0);
    clock.setReduced(false);
    await clock.advance(PRELOAD_QUIET_MS);
    await clock.frame();
    expect(target.reads).toEqual(["a"]);
  });

  test("reads nothing until the host is ready", async () => {
    const { clock, target } = await start([]);
    target.state.ready = false;
    target.state.roots = [root("a", 1)];
    await target.notify();
    await clock.frame();
    expect(target.reads).toEqual([]);
    target.state.ready = true;
    await target.notify();
    await clock.frame();
    expect(target.reads).toEqual(["a"]);
  });

  test("does not read again a page it could not keep until the chat moves", async () => {
    const { clock, target } = await start([root("a", 1)]);
    target.state.keeps = false;
    await clock.frame();
    await target.answer("a");
    await clock.advance(60_000);
    await clock.frame();
    expect(target.reads).toEqual(["a"]);
    target.state.keeps = true;
    target.state.roots = [root("a", 2)];
    await target.notify();
    await clock.advance(PRELOAD_CHANGE_MS);
    await clock.frame();
    expect(target.reads).toEqual(["a", "a"]);
  });

  test("tries a failed read again later, and gives up on a deleted chat", async () => {
    const { clock, target } = await start([root("a", 2), root("gone", 1)]);
    await clock.frame();
    await target.fail("a", new Error("Upstream answered 502"));
    await clock.frame();
    await target.fail("gone", new ApiError("Session not found", 404));
    await clock.advance(30_000);
    await clock.frame();
    expect(target.reads).toEqual(["a", "gone", "a"]);
    await target.answer("a");
    await clock.advance(10 * 60_000);
    await clock.frame();
    expect(target.reads).toEqual(["a", "gone", "a"]);
  });

  test("stops a read in flight when the user touches the app, and reads again once quiet", async () => {
    const { clock, target } = await start([root("a", 1)]);
    // More stops than the failures it gives up after: none of them counts.
    for (let stop = 0; stop < 4; stop++) {
      await clock.frame();
      expect(target.reads).toHaveLength(stop + 1);
      clock.touch();
      await flush();
      expect(target.signals[stop]!.aborted).toBe(true);
      await clock.frame();
      expect(target.reads).toHaveLength(stop + 1);
      await clock.advance(PRELOAD_QUIET_MS);
    }
    await clock.frame();
    await target.answer("a");
    expect(target.reads).toHaveLength(5);
    expect(target.stored.get("a")).toBe(1);
  });

  // Opening a phone's sidebar pulls the newest changed root chats.
  test("reads the newest root chats that changed at once when the sidebar opens, through its touches", async () => {
    const { clock, target, preload } = await startChanged(PULL_ROOTS + 2);
    clock.touch();
    preload.pull();
    await flush();
    for (let read = 0; read < PULL_ROOTS; read++) {
      await clock.frame();
      // The reader scrolls the sidebar: the read goes on.
      clock.touch();
      await flush();
      expect(target.signals.at(-1)!.aborted).toBe(false);
      await target.answer(target.reads.at(-1)!);
    }
    await clock.frame();
    expect(target.reads).toEqual(["r7", "r6", "r5", "r4", "r3", "r2"]);
    // The older ones wait for the pull to end and the touches to be quiet, as before it.
    await clock.advance(PULL_MS - 100);
    clock.touch();
    await clock.advance(100);
    await clock.frame();
    expect(target.reads).toHaveLength(PULL_ROOTS);
    await clock.advance(PRELOAD_QUIET_MS);
    await clock.frame();
    expect(target.reads.at(-1)).toBe("r1");
  });

  test("pulls at most once in five seconds, gives way to the host's reads, and not under reduced data", async () => {
    const { clock, target, preload } = await startChanged(3);
    clock.setReduced(true);
    preload.pull();
    await flush();
    await clock.frame();
    expect(target.reads).toEqual([]);
    clock.setReduced(false);
    await clock.advance(PULL_MS);
    clock.touch();
    preload.pull();
    await flush();
    await clock.frame();
    expect(target.reads).toEqual(["r2"]);
    // The open chat's read stops the pull's, which goes on once the host's reads end.
    await target.startRead();
    expect(target.signals.at(-1)!.aborted).toBe(true);
    await clock.frame();
    expect(target.reads).toEqual(["r2"]);
    target.state.busy = false;
    await clock.advance(300);
    await clock.frame();
    expect(target.reads).toEqual(["r2", "r2"]);
    await target.answer("r2");
    // The pull goes on to the older ones that changed while its window lasts.
    await clock.frame();
    await target.answer("r1");
    await clock.frame();
    await target.answer("r0");
    expect(target.reads).toEqual(["r2", "r2", "r1", "r0"]);
    // Opening the sidebar again inside the window does not extend it: a chat that changes after it
    // waits for quiet and for its change to settle, as before the pull.
    await clock.advance(PULL_MS - 400);
    clock.touch();
    preload.pull();
    await flush();
    await clock.advance(200);
    target.state.roots = target.state.roots.map((info) => (info.id === "r1" ? root("r1", 300) : info));
    await target.notify();
    await clock.frame();
    expect(target.reads).toHaveLength(4);
    await clock.advance(PRELOAD_CHANGE_MS);
    await clock.frame();
    expect(target.reads.at(-1)).toBe("r1");
  });

  test("stops a read in flight when the host starts a read for the screen", async () => {
    const { clock, target } = await start([root("a", 1)]);
    await clock.frame();
    await target.startRead();
    expect(target.signals[0]!.aborted).toBe(true);
    await clock.advance(60_000);
    await clock.frame();
    expect(target.reads).toEqual(["a"]);
    target.state.busy = false;
    await target.notify();
    await clock.advance(PRELOAD_QUIET_MS);
    await clock.frame();
    expect(target.reads).toEqual(["a", "a"]);
  });

  test("does not count a read cut off by backgrounding or a reconnect as a failure", async () => {
    const { clock, target } = await start([root("a", 1)]);
    const cuts = ["cancelled", "connection_lost", "cancelled", "connection_lost"];
    for (const [at, code] of cuts.entries()) {
      await clock.frame();
      expect(target.reads).toHaveLength(at + 1);
      await target.fail("a", cut(code));
      await clock.advance(PRELOAD_QUIET_MS);
    }
    await clock.frame();
    expect(target.reads).toHaveLength(cuts.length + 1);
    await target.answer("a");
    expect(target.stored.get("a")).toBe(1);
    disposers.splice(0).forEach((dispose) => dispose());
  });
});

test("the fixture host keeps its newest main chats' pages, never a subagent or a running chat", async () => {
  const tails = memoryTailStorage();
  const core = createFixtureCore({ offlineHost: false, tails });
  const host = core.host("local")!;
  const kept = () => [...tails.values.keys()].filter((key) => key.includes(":tail:")).map((key) => key.split(":tail:")[1]!);
  host.startPreload({ ...preloadEnvironment, lastInteraction: () => -Infinity, reducedData: () => false });
  const start = Date.now();
  while (!kept().includes(fixtureIds.idle)) {
    if (Date.now() - start > 5000) throw new Error(`timed out; kept ${kept().join(", ")}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const sessions = host.sessions();
  const child = (id: string) => !!sessions.find((info) => info.id === id)?.parentID;
  expect(kept().some(child)).toBe(false);
  expect(kept()).not.toContain(fixtureIds.working);
  core.dispose();
});

test("the fixture host never keeps a Side chat's page (preloadTargets)", async () => {
  const tails = memoryTailStorage();
  const core = createFixtureCore({ offlineHost: false, tails });
  const host = core.host("local")!;
  const kept = () => [...tails.values.keys()].filter((key) => key.includes(":tail:")).map((key) => key.split(":tail:")[1]!);
  const until = async (condition: () => boolean, what: string) => {
    const start = Date.now();
    while (!condition()) {
      if (Date.now() - start > 5000) throw new Error(`timed out waiting for ${what}; kept ${kept().join(", ")}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  await until(() => host.phase() === "ready", "the host");
  // The newest main chat in the catalog, which the sidebar lists under its owner, not on its own.
  const side = await host.openSideChat({ sessionID: fixtureIds.idle });
  await until(() => !!host.sideChats(fixtureIds.idle).data?.sessionIDs.includes(side), "the listed Side chat");
  expect(host.session(side)?.parentID).toBeFalsy();
  host.startPreload({ ...preloadEnvironment, lastInteraction: () => -Infinity, reducedData: () => false });
  // Newest first, one at a time: by the time an older chat is kept, the Side chat was passed over.
  await until(() => kept().includes(fixtureIds.readyToReview), "the older chat kept");
  expect(kept()).not.toContain(side);
  core.dispose();
});

/** The fixture host with `opened` chats whose pages were kept when they were opened, and its preload on a manual clock. */
async function withOpened(opened: number) {
  const tails = memoryTailStorage();
  const core = createFixtureCore({ offlineHost: false, tails });
  const fake = fixtureTransport(core);
  const base = fake.sessions.get(fixtureIds.idle)!;
  const store = createTailStore({ storage: tails, key: "local" });
  const ids = Array.from({ length: opened }, (_, index) => `ses_opened_${index}`);
  // All listed before the host's first read of the catalog, which the first await lets start.
  const pages = ids.map((id, index) => {
    const info = { ...base, id, title: id, time: { ...base.time, created: 500, updated: 1000 + index } };
    const messages = [{ id: `msg_${index}`, type: "user", text: "Hello", time: { created: 500 } }] as MessageInfo[];
    fake.sessions.set(id, info);
    fake.timelines.set(id, { messages, pending: [], info });
    return { info, messages, inbox: [], hasOlder: false };
  });
  await store.put(pages);
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the host");
  // The preload starts with the store's index read, as in the app, where the host is not ready yet.
  await host.tails!.open();
  const clock = environment();
  host.startPreload(clock.env);
  // The pages the preload read: not those of chats the host holds live, which it reads for their own sake.
  const reads = () =>
    fake.calls
      .flatMap((call) => (call.method === "GET" ? [/\/session\/([^/]+)\/message$/.exec(call.path)?.[1]] : []))
      .filter((id): id is string => !!id && !ids.includes(id) && !host.heldSessions().includes(id));
  return { core, host, clock, ids, reads, tails };
}

test("the fixture host's preload stores its pages as preloaded ones, and an opened chat's page is not one", async () => {
  const { core, host, clock, ids, tails } = await withOpened(5);
  const index = () => JSON.parse(tails.values.get("opencode-tails:local:index") ?? '{"entries":{}}').entries as Record<string, { preloaded?: true }>;
  const preloaded = () => Object.keys(index()).filter((id) => index()[id]!.preloaded);
  for (let round = 0; round < 10 && !preloaded().length; round++) {
    await clock.advance(PRELOAD_QUIET_MS + PRELOAD_CHANGE_MS);
    await clock.frame();
    await host.tails!.drop([]);
  }
  expect(preloaded().length).toBeGreaterThan(0);
  expect(preloaded().some((id) => ids.includes(id))).toBe(false);
  expect(ids.every((id) => id in index())).toBe(true);
  core.dispose();
});

test("the fixture host's preload reads no chat while opened chats hold every slot", async () => {
  const { core, host, clock, ids, reads } = await withOpened(TAIL_ENTRIES);
  await clock.frame();
  await clock.advance(PRELOAD_QUIET_MS + PRELOAD_CHANGE_MS);
  await clock.frame();
  await host.tails!.drop([]);
  expect(reads()).toEqual([]);
  expect(ids.map((id) => host.tails!.stored(id) !== undefined)).toEqual(ids.map(() => true));
  core.dispose();
});

test("the fixture host's preload keeps a 1.4 MB chat, and opening it shows rows before the host's read answers", async () => {
  const tails = memoryTailStorage();
  const core = createFixtureCore({ offlineHost: false, tails });
  const fake = fixtureTransport(core);
  const id = "ses_preload_big";
  const base = fake.sessions.get(fixtureIds.idle)!;
  const newest = Math.max(...[...fake.sessions.values()].map((info) => info.time.updated)) + 1000;
  const info = { ...base, id, title: id, time: { ...base.time, created: newest - 2000, updated: newest } } as SessionInfo;
  const big = "x".repeat(1_400_000);
  const messages = [
    { id: "msg_preload_big_prompt", type: "user", text: "Explain", time: { created: newest - 2000 } },
    {
      id: "msg_preload_big_reply",
      type: "assistant",
      content: [{ type: "text", text: big }],
      time: { created: newest - 1000, completed: newest - 500 },
      finish: "stop",
    },
  ] as unknown as MessageInfo[];
  fake.sessions.set(id, info);
  fake.timelines.set(id, { messages, pending: [], info });
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the host");
  host.startPreload({ ...preloadEnvironment, lastInteraction: () => -Infinity, reducedData: () => false });
  const key = `opencode-tails:local:tail:${id}`;
  await until(() => tails.values.has(key), "the preloaded page");
  const fullPageReads = () =>
    fake.calls.filter((call) => call.method === "GET" && call.path === `/api/session/${id}/message` && String(call.query?.limit) === "20").length;
  expect(fullPageReads()).toBe(1);
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  fake.addRoute(async (_call, next) => {
    await gate;
    return next();
  });
  const timeline = host.openSession(id);
  await until(() => timeline.messages().length > 0, "the preloaded page on screen");
  expect(timeline.messages().map((message) => message.id)).toContain("msg_preload_big_reply");
  expect(timeline.state()).toBe("loading");
  release();
  await until(() => timeline.state() === "ready", "the host's read");
  expect(fullPageReads()).toBe(1);
  timeline.release();
  core.dispose();
});
