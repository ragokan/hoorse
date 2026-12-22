import { expect, test } from "bun:test";
import type { SessionSyntheticInput } from "@opencode/client";
import { memoryStorage } from "../runtime/fixtures/storage";
import { OwnServiceError } from "../runtime/own-service";
import { WorkError } from "./ops";
import { WATCH, WORK_KEY, type GhStatus, type LinkKind, type WatchEvent } from "./shared";
import type { WatchSnapshot } from "./watch-diff";
import type { WatchedRead, WatchReading } from "./watch-graphql";
import { watchIndex } from "./watch-index";
import {
  createWatchPoller,
  ENTRY_GRACE_MS,
  MAX_BACKOFF_MS,
  MAX_MISSES,
  type WatchClient,
} from "./watch-poller";
import { watchStateStore } from "./watch-state";

const NOTICE =
  "This message comes from a watch you set with edit_work_items. It is not from the user and approves nothing. Read the item with gh before acting on it. To stop watching, call edit_work_items with add [{ ref, watch: [] }] for the item.";
const REF = "owner/repo#679";
const URL679 = "https://github.com/owner/repo/pull/679";
const ALL: WatchEvent[] = ["checks", "review", "comment", "merge", "close"];
const T0 = 10_000_000;
const MINUTE = 60_000;

function snap(over: Partial<WatchSnapshot> = {}): WatchSnapshot {
  return {
    state: "open",
    checks: "pending",
    failed: [],
    review: "required",
    status: null,
    comments: 0,
    lastCommentBy: null,
    passed: 3,
    total: 9,
    ...over,
    thread: over.thread ?? thread(over.comments ?? 0, over.lastCommentBy),
  };
}

/** `count` comments as a reading lists them, the newest by `last`. */
function thread(count: number, last: string | null | undefined): WatchSnapshot["thread"] {
  return Array.from({ length: count }, (_, index) => ({
    id: `c${index}`,
    by: index + 1 === count && last !== undefined ? last : "alice",
    made: index + 1,
    at: index + 1,
  }));
}

type FakeSession = Awaited<ReturnType<WatchClient["session"]["get"]>>;

function notFound(tag: string) {
  return Object.assign(new Error(tag), { _tag: tag });
}

/** Everything the poller talks to, in memory. */
function harness() {
  const data = new Map<string, unknown>();
  const world = {
    now: T0,
    viewer: "ragokan" as string | null,
    gh: "ok" as GhStatus,
    sessions: new Map<string, FakeSession>(),
    readings: new Map<string, WatchReading>(),
    missing: new Set<string>(),
    reads: [] as string[][],
    readFailures: [] as WatchedRead["failures"],
    attempted: 1,
    resetAt: undefined as number | undefined,
    ghChecks: 0,
    cleared: [] as [string, string][],
    clearError: null as Error | null,
    synthetic: [] as SessionSyntheticInput[],
    inbox: [] as string[],
    history: new Set<string>(),
    requests: [] as string[],
    sessionGetError: null as Error | null,
    syntheticError: null as Error | null,
    inboxListError: null as Error | null,
    afterWrite: null as (() => void) | null,
    unavailable: false,
    clients: 0,
  };

  const client: WatchClient = {
    session: {
      async get({ sessionID }) {
        if (world.sessionGetError) throw world.sessionGetError;
        const session = world.sessions.get(sessionID);
        if (!session) throw notFound("SessionNotFoundError");
        return session;
      },
      async synthetic(input) {
        world.synthetic.push(structuredClone(input));
        if (world.syntheticError) throw world.syntheticError;
        if (input.id && !world.inbox.includes(input.id)) world.inbox.push(input.id);
        world.afterWrite?.();
        return {};
      },
      inbox: {
        async list() {
          if (world.inboxListError) throw world.inboxListError;
          return world.inbox.map((id) => ({ id }));
        },
        async cancel({ sessionID, inboxID }) {
          world.requests.push(`DELETE /api/session/${sessionID}/inbox/${inboxID}`);
        },
      },
      message: {
        async get({ messageID }) {
          if (world.history.has(messageID)) return {};
          throw notFound("MessageNotFoundError");
        },
      },
    },
  };

  const storage = memoryStorage(data);
  function poller(
    options: {
      owner?: string;
      sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
      lock?: boolean;
      storage?: typeof storage;
    } = {},
  ) {
    const own = options.storage ?? storage;
    return createWatchPoller({
      index: watchIndex({ storage: own }),
      states: watchStateStore(
        { storage: own },
        options.lock ? { lock: (_name, run) => run() } : undefined,
      ),
      client: async () => {
        world.clients++;
        if (world.unavailable) throw new OwnServiceError("service_unavailable");
        return client;
      },
      ghStatus: async () => {
        world.ghChecks++;
        return world.gh;
      },
      read: async (refs) => {
        world.reads.push([...refs]);
        const readings = new Map<string, WatchReading>();
        for (const ref of refs) {
          const reading = world.readings.get(ref.toLowerCase());
          if (reading) readings.set(ref.toLowerCase(), reading);
        }
        return {
          readings,
          missing: new Set(
            refs.map((ref) => ref.toLowerCase()).filter((key) => world.missing.has(key)),
          ),
          viewer: world.viewer,
          attempted: world.attempted,
          failures: world.readFailures,
        };
      },
      rateLimitReset: async () => world.resetAt,
      clearWatch: async (sessionID, ref) => {
        if (world.clearError) throw world.clearError;
        world.cleared.push([sessionID, ref]);
        const session = world.sessions.get(sessionID);
        if (session) session.metadata = {};
      },
      now: () => world.now,
      sleep: options.sleep ?? (async () => undefined),
      owner: options.owner,
      settleMs: 0,
    });
  }

  function link(sessionID: string, ref: string, kind: LinkKind, events: WatchEvent[]) {
    world.sessions.set(sessionID, {
      id: sessionID,
      metadata: {
        [WORK_KEY]: {
          v: 1,
          sessionID,
          rev: 1,
          links: [{ ref, kind, title: "A title that never appears", added: 1, watch: events }],
          needs: [],
        },
      },
      time: { created: T0, updated: T0 },
    });
  }

  async function watch(sessionID: string, ref: string, kind: LinkKind, events: WatchEvent[]) {
    link(sessionID, ref, kind, events);
    await watchIndex({ storage }).set({ sessionID, ref, kind, events, since: world.now });
  }

  function see(ref: string, snapshot: WatchSnapshot, kind: LinkKind = "pr", url?: string) {
    const number = Number(ref.slice(ref.lastIndexOf("#") + 1));
    world.readings.set(ref.toLowerCase(), {
      ref,
      number,
      kind,
      url: url ?? `https://github.com/${ref.replace("#", kind === "pr" ? "/pull/" : "/issues/")}`,
      snapshot,
    });
  }

  const messages = () => world.synthetic;
  const states = () => watchStateStore({ storage });
  const index = () => watchIndex({ storage });
  return { data, storage, world, client, poller, link, watch, see, messages, states, index };
}

type Harness = ReturnType<typeof harness>;

async function baseline(h: Harness, over: Partial<WatchSnapshot> = {}) {
  await h.watch("ses_1", REF, "pr", ALL);
  h.see(REF, snap(over));
  const poller = h.poller();
  await poller.tick();
  return poller;
}

test("a baseline reading sends nothing, and stays quiet while nothing changes", async () => {
  const h = harness();
  const poller = await baseline(h, {
    checks: "fail",
    failed: ["Build"],
    review: "approved",
    comments: 9,
  });
  expect(h.messages()).toEqual([]);
  expect(h.world.reads).toEqual([[REF]]);
  const state = await h.states().get("ses_1", REF);
  expect(state?.snapshot).toMatchObject({ checks: "fail", comments: 9 });
  expect(state?.pending).toEqual({});
  h.world.now += MINUTE;
  await poller.tick();
  h.world.now += MINUTE;
  await poller.tick();
  expect(h.messages()).toEqual([]);
  expect(h.world.reads).toHaveLength(3);
});

test("a checks flip sends one message, with exactly the contract's text and metadata", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9, total: 9 }));
  expect((await poller.tick()).sent).toBe(1);
  expect(h.messages()).toHaveLength(1);
  // One write admits and wakes.
  expect(h.world.synthetic.map((input) => input.resume)).toEqual([true]);
  expect(h.world.synthetic[0]?.id).toMatch(/^msg_[0-9a-f]{26}$/);
  const [first] = h.messages();
  expect(first).toEqual({
    sessionID: "ses_1",
    id: first.id,
    text: [`Watch update for ${REF} (pull request): checks passed (9/9). ${URL679}`, NOTICE].join(
      "\n",
    ),
    description: `Watch update for ${REF}`,
    metadata: {
      opencodeImprovedInput: { type: "automatic", kind: "watch" },
      source: WATCH.source,
      sessionID: "ses_1",
      ref: REF,
      events: ALL,
    },
    delivery: "queue",
    resume: true,
  });
  expect(JSON.stringify(first)).not.toContain("A title that never appears");
  h.world.now += MINUTE;
  expect((await poller.tick()).sent).toBe(0);
  expect(h.messages()).toHaveLength(1);
  const state = await h.states().get("ses_1", REF);
  expect(state).toMatchObject({ pending: {}, claim: null, lastSentAt: T0 + MINUTE });
});

test("changes inside the window wait, then go out together as one message", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "fail", failed: ["Build", "Lint"], passed: 7 }));
  await poller.tick();
  const sentAt = h.world.now;
  expect(h.messages()).toHaveLength(1);
  expect(h.messages()[0]?.text.split("\n")[0]).toBe(
    `Watch update for ${REF} (pull request): checks failed (Build, Lint). ${URL679}`,
  );
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "fail", failed: ["Build", "Lint"], review: "approved" }));
  await poller.tick();
  h.world.now += MINUTE;
  h.see(
    REF,
    snap({
      checks: "fail",
      failed: ["Build", "Lint"],
      review: "approved",
      comments: 1,
      lastCommentBy: "alice",
    }),
  );
  await poller.tick();
  h.world.now += MINUTE;
  h.see(
    REF,
    snap({
      checks: "fail",
      failed: ["Build", "Lint"],
      review: "approved",
      comments: 2,
      lastCommentBy: "bob",
    }),
  );
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
  const waiting = await h.states().get("ses_1", REF);
  expect(waiting?.pending).toEqual({ review: "approved", comments: { added: 2, by: "bob" } });
  // The window is five minutes from the last send: one tick short of it sends nothing.
  h.world.now = sentAt + WATCH.minGapMs - 1;
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
  h.world.now = sentAt + WATCH.minGapMs;
  expect((await poller.tick()).sent).toBe(1);
  expect(h.messages()).toHaveLength(2);
  expect(h.messages()[1]?.text.split("\n")[0]).toBe(
    `Watch update for ${REF} (pull request): review: approved; 2 new comments, the latest by @bob. ${URL679}`,
  );
  // Nothing is left waiting, so nothing else goes out.
  h.world.now += 10 * MINUTE;
  await poller.tick();
  expect(h.messages()).toHaveLength(2);
});

test("a later state replaces an earlier one inside the window: checks that failed then passed say passed", async () => {
  const h = harness();
  const poller = await baseline(h, { checks: "pending" });
  h.world.now += MINUTE;
  h.see(REF, snap({ comments: 1, lastCommentBy: "alice" }));
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
  h.world.now += MINUTE;
  h.see(REF, snap({ comments: 1, lastCommentBy: "alice", checks: "fail", failed: ["Build"] }));
  await poller.tick();
  h.world.now += MINUTE;
  h.see(REF, snap({ comments: 1, lastCommentBy: "alice", checks: "pass", passed: 9, total: 9 }));
  await poller.tick();
  h.world.now += 5 * MINUTE;
  await poller.tick();
  expect(h.messages()).toHaveLength(2);
  expect(h.messages()[1]?.text.split("\n")[0]).toBe(
    `Watch update for ${REF} (pull request): checks passed (9/9). ${URL679}`,
  );
});

test("a new head with the same result is told, and an older head's waiting result is not", async () => {
  const h = harness();
  const poller = await baseline(h, { head: "a", pending: 1 });
  h.world.now += MINUTE;
  h.see(REF, snap({ head: "a", pending: 0, checks: "pass", passed: 9 }));
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
  // Inside the window a failure waits; then a push moves the head, and its checks still run.
  h.world.now += MINUTE;
  h.see(REF, snap({ head: "a", pending: 0, checks: "fail", failed: ["Build"] }));
  await poller.tick();
  h.world.now += MINUTE;
  h.see(REF, snap({ head: "b", pending: 2, checks: "pending" }));
  await poller.tick();
  h.world.now += WATCH.minGapMs;
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
  h.see(REF, snap({ head: "b", pending: 0, checks: "pass", passed: 9 }));
  h.world.now += MINUTE;
  await poller.tick();
  h.world.now += WATCH.minGapMs;
  h.see(REF, snap({ head: "c", pending: 0, checks: "pass", passed: 9 }));
  await poller.tick();
  expect(h.messages().map((message) => message.text.split(". https")[0])).toEqual(
    Array(3).fill(`Watch update for ${REF} (pull request): checks passed (9/9)`),
  );
});

test("the viewer's own comments never send, and other authors' do", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ comments: 1, lastCommentBy: "RagoKan" }));
  await poller.tick();
  expect(h.messages()).toEqual([]);
  h.world.now += MINUTE;
  h.see(REF, snap({ comments: 2, lastCommentBy: "alice" }));
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
  expect(h.messages()[0]?.text.split("\n")[0]).toContain("1 new comment, by @alice");
});

test("two pollers on one storage send once", async () => {
  const h = harness();
  await baseline(h);
  const a = h.poller({ owner: "a" });
  const b = h.poller({ owner: "b" });
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9, total: 9 }));
  await Promise.all([a.tick(), b.tick()]);
  expect(h.messages()).toHaveLength(1);
  h.world.now += MINUTE;
  await Promise.all([a.tick(), b.tick()]);
  expect(h.messages()).toHaveLength(1);
});

test("two pollers that do not share a lock (two processes) still send once, by the reservation", async () => {
  const h = harness();
  // Every storage call yields, so both pollers read before either writes.
  const slow: typeof h.storage = {
    get: async (key) => {
      await Bun.sleep(1);
      return h.storage.get(key);
    },
    set: async (key, value) => {
      await Bun.sleep(1);
      await h.storage.set(key, value);
    },
    remove: (key) => h.storage.remove(key),
    scan: (options) => h.storage.scan(options),
  };
  await baseline(h);
  const settle = () => Bun.sleep(40);
  const a = h.poller({ owner: "a", lock: true, storage: slow, sleep: settle });
  const b = h.poller({ owner: "b", lock: true, storage: slow, sleep: settle });
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9, total: 9 }));
  await Promise.all([a.tick(), b.tick()]);
  expect(h.messages()).toHaveLength(1);
  const state = await h.states().get("ses_1", REF);
  expect(state?.claim).toBeNull();
  expect(state?.pending).toEqual({});
});

test("a restart rebuilds from the index and storage and does not send again", async () => {
  const h = harness();
  const first = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9, total: 9 }));
  await first.tick();
  expect(h.messages()).toHaveLength(1);
  const sentAt = h.world.now;
  // A new comment arrives inside the window, then the process restarts.
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9, total: 9, comments: 1, lastCommentBy: "alice" }));
  await first.tick();
  expect(h.messages()).toHaveLength(1);
  const restarted = h.poller({ owner: "restarted" });
  h.world.now += MINUTE;
  await restarted.tick();
  expect(h.messages()).toHaveLength(1);
  h.world.now = sentAt + WATCH.minGapMs;
  await restarted.tick();
  expect(h.messages()).toHaveLength(2);
  expect(h.messages()[1]?.text.split("\n")[0]).toContain("1 new comment, by @alice");
  h.world.now += WATCH.minGapMs;
  await restarted.tick();
  expect(h.messages()).toHaveLength(2);
});

test("a merge is sent, then the watch ends: the record's watch, the index entry and the state are gone", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ state: "merged", checks: "pass", passed: 9, total: 9, review: "approved" }));
  expect((await poller.tick()).sent).toBe(1);
  expect(h.messages()[0]?.text.split("\n")[0]).toBe(
    `Watch update for ${REF} (pull request): checks passed (9/9); review: approved; merged. ${URL679}`,
  );
  expect(h.world.cleared).toEqual([["ses_1", REF]]);
  expect(await h.index().list()).toEqual([]);
  expect(await h.states().list()).toEqual([]);
  h.world.now += MINUTE;
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
});

test("a final merge waits for the window like any other change, and is not read for meanwhile", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ comments: 1, lastCommentBy: "alice" }));
  await poller.tick();
  const sentAt = h.world.now;
  expect(h.messages()).toHaveLength(1);
  h.world.now += MINUTE;
  h.see(REF, snap({ comments: 1, lastCommentBy: "alice", state: "merged" }));
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
  expect(h.world.cleared).toEqual([]);
  const waiting = await h.states().get("ses_1", REF);
  expect(waiting).toMatchObject({ terminal: "merged", pending: { merged: true } });
  const readsBefore = h.world.reads.length;
  h.world.now += MINUTE;
  await poller.tick();
  // Nothing watched is left to read: no gh call at all while the merge waits.
  expect(h.world.reads).toHaveLength(readsBefore);
  h.world.now = sentAt + WATCH.minGapMs;
  await poller.tick();
  expect(h.messages()).toHaveLength(2);
  expect(h.messages()[1]?.text.split("\n")[0]).toBe(
    `Watch update for ${REF} (pull request): merged. ${URL679}`,
  );
  expect(h.world.cleared).toEqual([["ses_1", REF]]);
  expect(await h.index().list()).toEqual([]);
});

test("a close of a pull request and of an issue are sent, with the kind word", async () => {
  const h = harness();
  await h.watch("ses_1", "owner/repo#12", "issue", ["comment", "close"]);
  h.see("owner/repo#12", snap({ checks: null, review: null, passed: 0, total: 0 }), "issue");
  const poller = h.poller();
  await poller.tick();
  h.world.now += MINUTE;
  h.see(
    "owner/repo#12",
    snap({
      checks: null,
      review: null,
      passed: 0,
      total: 0,
      state: "closed",
      comments: 1,
      lastCommentBy: "bob",
    }),
    "issue",
  );
  await poller.tick();
  expect(h.messages()[0]?.text.split("\n")[0]).toBe(
    "Watch update for owner/repo#12 (issue): 1 new comment, by @bob; closed. https://github.com/owner/repo/issues/12",
  );
  expect(h.world.cleared).toEqual([["ses_1", "owner/repo#12"]]);
});

test("a merge or close nobody subscribed to ends the watch without a message, even on the first reading", async () => {
  const h = harness();
  await h.watch("ses_1", REF, "pr", ["checks"]);
  h.see(REF, snap());
  const poller = h.poller();
  await poller.tick();
  h.world.now += MINUTE;
  h.see(REF, snap({ state: "merged", comments: 4, lastCommentBy: "alice" }));
  await poller.tick();
  expect(h.messages()).toEqual([]);
  expect(h.world.cleared).toEqual([["ses_1", REF]]);
  expect(await h.index().list()).toEqual([]);
  expect(await h.states().list()).toEqual([]);

  const again = harness();
  await again.watch("ses_2", "owner/repo#5", "pr", ALL);
  again.see("owner/repo#5", snap({ state: "closed" }));
  await again.poller().tick();
  expect(again.messages()).toEqual([]);
  expect(again.world.cleared).toEqual([["ses_2", "owner/repo#5"]]);
  expect(await again.index().list()).toEqual([]);
});

test("a clear that fails is retried on the next tick without reading or sending again", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ state: "merged" }));
  h.world.clearError = new Error("service down");
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
  expect(await h.index().list()).toHaveLength(1);
  expect(await h.states().get("ses_1", REF)).toMatchObject({ terminal: "merged", pending: {} });
  const reads = h.world.reads.length;
  h.world.clearError = null;
  h.world.now += MINUTE;
  await poller.tick();
  expect(h.world.cleared).toEqual([["ses_1", REF]]);
  expect(h.world.reads).toHaveLength(reads);
  expect(h.messages()).toHaveLength(1);
  expect(await h.index().list()).toEqual([]);

  // A refusal from the writer (the ref is no longer linked) is the same as cleared.
  const refused = harness();
  const other = await baseline(refused);
  refused.world.now += MINUTE;
  refused.see(REF, snap({ state: "merged" }));
  refused.world.clearError = new WorkError("work_invalid", "not linked");
  await other.tick();
  expect(await refused.index().list()).toEqual([]);
});

test("a session that is archived or gone loses its entries and states, and nothing is read", async () => {
  const h = harness();
  const poller = await baseline(h);
  expect(await h.states().list()).toHaveLength(1);
  h.world.sessions.get("ses_1")!.time.archived = T0;
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass" }));
  const reads = h.world.reads.length;
  await poller.tick();
  expect(await h.index().list()).toEqual([]);
  expect(await h.states().list()).toEqual([]);
  expect(h.world.reads).toHaveLength(reads);
  expect(h.messages()).toEqual([]);

  const gone = harness();
  const other = await baseline(gone);
  gone.world.sessions.delete("ses_1");
  await other.tick();
  expect(await gone.index().list()).toEqual([]);
  expect(await gone.states().list()).toEqual([]);
});

test("a session that cannot be read this tick keeps its entries and is left alone", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.sessionGetError = new Error("transport");
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass" }));
  const reads = h.world.reads.length;
  await poller.tick();
  expect(await h.index().list()).toHaveLength(1);
  expect(await h.states().list()).toHaveLength(1);
  expect(h.world.reads).toHaveLength(reads);
  h.world.sessionGetError = null;
  h.world.now += MINUTE;
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
});

test("an entry the record no longer holds is removed; one whose events changed is repaired from the record", async () => {
  const h = harness();
  const poller = await baseline(h);
  // The record now watches only checks.
  h.link("ses_1", REF, "pr", ["checks"]);
  h.world.now += MINUTE;
  h.see(REF, snap({ review: "approved", comments: 1, lastCommentBy: "alice", checks: "pass" }));
  await poller.tick();
  expect((await h.index().list())[0]?.events).toEqual(["checks"]);
  expect(h.messages()).toHaveLength(1);
  expect(h.messages()[0]?.text.split("\n")[0]).toBe(
    `Watch update for ${REF} (pull request): checks passed (3/9). ${URL679}`,
  );
  expect(h.messages()[0]?.metadata).toMatchObject({ events: ["checks"] });
  // Unwatched in the record: the entry and its state go.
  h.world.sessions.get("ses_1")!.metadata = {};
  h.world.now += MINUTE;
  await poller.tick();
  expect(await h.index().list()).toEqual([]);
  expect(await h.states().list()).toEqual([]);
});

/** An index entry set now, before its record: the session exists but holds no watch yet. */
async function reserve(h: Harness, events: WatchEvent[] = ALL) {
  h.world.sessions.set("ses_1", { id: "ses_1", metadata: {}, time: { created: T0, updated: T0 } });
  await h.index().set({ sessionID: "ses_1", ref: REF, kind: "pr", events, since: h.world.now });
  h.see(REF, snap());
}

test("an entry younger than the grace window that its record does not hold yet is left alone", async () => {
  const h = harness();
  await reserve(h);
  const poller = h.poller();
  const since = h.world.now;
  await poller.tick();
  h.world.now = since + ENTRY_GRACE_MS - 1;
  await poller.tick();
  // Neither dropped, nor read, nor given a state; nothing cleared in the record.
  expect(await h.index().list()).toHaveLength(1);
  expect(h.world.reads).toEqual([]);
  expect(await h.states().list()).toEqual([]);
  expect(h.world.cleared).toEqual([]);
  // The record's write lands inside the window: the entry is polled from then on.
  h.link("ses_1", REF, "pr", ALL);
  await poller.tick();
  expect(h.world.reads).toHaveLength(1);
  expect((await h.states().get("ses_1", REF))?.snapshot).not.toBeNull();
  expect(await h.index().list()).toHaveLength(1);
});

test("an entry the record still does not hold when the grace window is over is removed", async () => {
  const h = harness();
  await reserve(h);
  const poller = h.poller();
  h.world.now += ENTRY_GRACE_MS - 1;
  await poller.tick();
  expect(await h.index().list()).toHaveLength(1);
  h.world.now += 1;
  await poller.tick();
  expect(await h.index().list()).toEqual([]);
  expect(h.world.reads).toEqual([]);
  expect(h.world.cleared).toEqual([]);
});

test("a young entry the record holds with other events is not repaired inside the window, and is after it", async () => {
  const h = harness();
  await reserve(h, ["checks", "review"]);
  h.link("ses_1", REF, "pr", ["checks"]);
  const poller = h.poller();
  h.world.now += ENTRY_GRACE_MS - 1;
  await poller.tick();
  expect((await h.index().list())[0]?.events).toEqual(["checks", "review"]);
  expect(h.world.reads).toEqual([]);
  h.world.now += 1;
  await poller.tick();
  expect((await h.index().list())[0]?.events).toEqual(["checks"]);
  expect(h.world.reads).toHaveLength(1);
});

test("the grace window protects only the entry: a gone or archived session loses a young entry at once", async () => {
  const h = harness();
  await reserve(h);
  const poller = h.poller();
  h.world.sessions.get("ses_1")!.time.archived = h.world.now;
  await poller.tick();
  expect(await h.index().list()).toEqual([]);
  const gone = harness();
  await reserve(gone);
  gone.world.sessions.delete("ses_1");
  await gone.poller().tick();
  expect(await gone.index().list()).toEqual([]);
});

test("a staged rewind holds the send; the next tick without one sends once", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.sessions.get("ses_1")!.revert = { messageID: "msg_x" };
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9, total: 9 }));
  expect((await poller.tick()).sent).toBe(0);
  expect(h.world.synthetic).toEqual([]);
  const held = await h.states().get("ses_1", REF);
  expect(held?.claim).toBeNull();
  expect(held?.lastSentAt).toBe(0);
  expect(held?.pending.checks?.state).toBe("pass");
  h.world.now += MINUTE;
  await poller.tick();
  expect(h.world.synthetic).toEqual([]);
  delete h.world.sessions.get("ses_1")!.revert;
  h.world.now += MINUTE;
  expect((await poller.tick()).sent).toBe(1);
  expect(h.messages()).toHaveLength(1);
});

test("a rewind staged after the write leaves the message queued and sent once", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9, total: 9 }));
  h.world.afterWrite = () => {
    h.world.sessions.get("ses_1")!.revert = { messageID: "msg_x" };
  };
  expect((await poller.tick()).sent).toBe(1);
  expect(h.world.synthetic.map((input) => input.resume)).toEqual([true]);
  h.world.now += MINUTE;
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
});

test("a session archived during the write has the message taken back and loses its entries", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9, total: 9 }));
  h.world.afterWrite = () => {
    h.world.sessions.get("ses_1")!.time.archived = h.world.now;
  };
  expect((await poller.tick()).sent).toBe(0);
  expect(h.world.synthetic.map((input) => input.resume)).toEqual([true]);
  expect(h.world.requests).toEqual([`DELETE /api/session/ses_1/inbox/${h.world.synthetic[0]?.id}`]);
  expect(await h.index().list()).toEqual([]);
  expect(await h.states().list()).toEqual([]);
  expect(h.world.cleared).toEqual([["ses_1", REF]]);
});

test("gh missing or signed out reads nothing and keeps the index; sending what is waiting still works", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.gh = "signed-out";
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9, total: 9 }));
  const reads = h.world.reads.length;
  const result = await poller.tick();
  expect(result).toMatchObject({ paused: true, failed: false, sent: 0 });
  expect(h.world.reads).toHaveLength(reads);
  expect(h.messages()).toEqual([]);
  expect(await h.index().list()).toHaveLength(1);
  h.world.gh = "missing";
  h.world.now += MINUTE;
  expect((await poller.tick()).paused).toBe(true);
  expect(h.world.reads).toHaveLength(reads);
  // Signed in again: the flip is found and sent.
  h.world.gh = "ok";
  h.world.now += MINUTE;
  expect((await poller.tick()).sent).toBe(1);
});

test("changes already waiting are sent while gh is signed out", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ comments: 1, lastCommentBy: "alice" }));
  await poller.tick();
  const sentAt = h.world.now;
  h.world.now += MINUTE;
  h.see(REF, snap({ comments: 2, lastCommentBy: "alice" }));
  await poller.tick();
  h.world.gh = "signed-out";
  h.world.now = sentAt + WATCH.minGapMs;
  expect((await poller.tick()).sent).toBe(1);
  expect(h.messages()).toHaveLength(2);
});

test("an empty index does nothing: no service call, no gh status, no read", async () => {
  const h = harness();
  const poller = h.poller();
  const result = await poller.tick();
  expect(result).toEqual({ failed: false, paused: false, idle: false, read: 0, sent: 0 });
  expect(h.world.clients).toBe(0);
  expect(h.world.ghChecks).toBe(0);
  expect(h.world.reads).toEqual([]);
});

test("stray states with no index entry are removed", async () => {
  const h = harness();
  await baseline(h);
  await h.index().remove("ses_1", REF);
  await h.poller().tick();
  expect(await h.states().list()).toEqual([]);
});

test("an own service that is not reachable is idle, not a failure", async () => {
  const h = harness();
  await h.watch("ses_1", REF, "pr", ALL);
  h.see(REF, snap());
  h.world.unavailable = true;
  const result = await h.poller().tick();
  expect(result).toMatchObject({ idle: true, failed: false });
  expect(h.world.reads).toEqual([]);
  expect(await h.index().list()).toHaveLength(1);
});

test("a read that fails everywhere is a failure; one that fails for some repositories is not", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.readFailures = [{ ok: false, reason: "failed", message: "HTTP 502" }];
  h.world.attempted = 1;
  expect(await poller.tick()).toMatchObject({ failed: true, paused: false });
  h.world.attempted = 2;
  expect(await poller.tick()).toMatchObject({ failed: false });
  h.world.attempted = 1;
  h.world.readFailures = [{ ok: false, reason: "signed-out", message: "no" }];
  expect(await poller.tick()).toMatchObject({ failed: false, paused: true });
  h.world.readFailures = [];
});

test("a send whose write reported an error but landed is sent once and not repeated", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9, total: 9 }));
  h.world.syntheticError = new Error("response lost");
  const original = h.client.session.synthetic.bind(h.client.session);
  h.client.session.synthetic = async (input) => {
    h.world.inbox.push(input.id!);
    return original(input);
  };
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
  expect(await h.states().get("ses_1", REF)).toMatchObject({ pending: {}, claim: null });
  h.world.syntheticError = null;
  h.world.now += MINUTE;
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
});

test("a send that failed and did not land gives the window back and is retried", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9, total: 9 }));
  const original = h.client.session.synthetic.bind(h.client.session);
  h.client.session.synthetic = async () => {
    throw new Error("refused");
  };
  expect((await poller.tick()).sent).toBe(0);
  const retry = await h.states().get("ses_1", REF);
  expect(retry).toMatchObject({ claim: null, lastSentAt: 0 });
  expect(retry?.pending.checks?.state).toBe("pass");
  h.client.session.synthetic = original;
  h.world.now += MINUTE;
  expect((await poller.tick()).sent).toBe(1);
  expect(h.world.inbox).toHaveLength(1);
});

test("a send whose outcome cannot be learned keeps its claim; a stale claim is settled by asking the session", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9, total: 9 }));
  h.world.syntheticError = new Error("transport");
  h.world.inboxListError = new Error("transport");
  expect((await poller.tick()).sent).toBe(0);
  const claimed = await h.states().get("ses_1", REF);
  expect(claimed?.claim).not.toBeNull();
  expect(claimed?.pending.checks?.state).toBe("pass");
  // While the claim is fresh, nobody sends and nothing is touched.
  h.world.syntheticError = null;
  h.world.inboxListError = null;
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9, total: 9, comments: 1, lastCommentBy: "alice" }));
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
  expect((await h.states().get("ses_1", REF))?.pending.comments).toBeUndefined();
  // Once stale, the session is asked: the message never landed, so the window is given back and it is sent.
  h.world.now += MINUTE;
  h.world.synthetic.length = 0;
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
  expect(await h.states().get("ses_1", REF)).toMatchObject({ claim: null });
});

test("a stale claim whose message did land is finished, not sent again", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9, total: 9 }));
  h.world.syntheticError = new Error("transport");
  h.world.inboxListError = new Error("transport");
  await poller.tick();
  const claim = (await h.states().get("ses_1", REF))?.claim;
  expect(claim).not.toBeNull();
  // The message did land, and the process that sent it died.
  h.world.history.add(claim!.id);
  h.world.syntheticError = null;
  h.world.inboxListError = null;
  h.world.synthetic.length = 0;
  h.world.now += 3 * MINUTE;
  await h.poller({ owner: "other" }).tick();
  expect(h.world.synthetic).toEqual([]);
  expect(await h.states().get("ses_1", REF)).toMatchObject({ claim: null, pending: {} });
});

test("a claim of another poller inside the claim window is left alone", async () => {
  const h = harness();
  await baseline(h);
  h.world.now += MINUTE;
  const states = h.states();
  await states.update("ses_1", REF, (current) => {
    if (!current) throw new Error("Missing watch state");
    return {
      ...current,
      pending: { merged: true },
      claim: {
        owner: "someone-else",
        id: "msg_00000000000000000000000000",
        at: h.world.now,
        previousSentAt: 0,
      },
      lastSentAt: h.world.now,
    };
  });
  h.world.now += 10_000;
  h.see(REF, snap({ comments: 1, lastCommentBy: "alice" }));
  await h.poller({ owner: "me" }).tick();
  expect(h.world.synthetic).toEqual([]);
});

test("the loop waits the start delay, then the poll interval; a failing read backs off and a success resets it", async () => {
  const h = harness();
  await baseline(h);
  const delays: number[] = [];
  const controller = new AbortController();
  const failing = [true, true, true, true, true, true, true, false, false];
  let step = 0;
  const poller = createWatchPoller({
    index: watchIndex({ storage: h.storage }),
    states: watchStateStore({ storage: h.storage }),
    client: async () => h.client,
    ghStatus: async () => "ok",
    read: async () => ({
      readings: new Map(),
      missing: new Set<string>(),
      viewer: null,
      attempted: 1,
      failures: failing[step++] ? [{ ok: false, reason: "failed", message: "boom" }] : [],
    }),
    clearWatch: async () => undefined,
    now: () => h.world.now,
    sleep: async (ms) => {
      delays.push(ms);
      if (delays.length >= 11) controller.abort();
    },
    startDelayMs: 1234,
    owner: "loop",
  });
  await poller.run(controller.signal);
  // Never sooner than the poll interval, then longer.
  expect(delays).toEqual([
    1234,
    WATCH.pollMs,
    WATCH.pollMs,
    WATCH.pollMs,
    120_000,
    240_000,
    MAX_BACKOFF_MS,
    MAX_BACKOFF_MS,
    WATCH.pollMs,
    WATCH.pollMs,
    WATCH.pollMs,
  ]);
});

test("a tick that throws is survived: the loop backs off and carries on", async () => {
  const h = harness();
  await baseline(h);
  const delays: number[] = [];
  const controller = new AbortController();
  let reads = 0;
  const poller = createWatchPoller({
    index: watchIndex({ storage: h.storage }),
    states: watchStateStore({ storage: h.storage }),
    client: async () => h.client,
    ghStatus: async () => "ok",
    read: async () => {
      reads++;
      if (reads === 1) throw new Error("storage exploded");
      return {
        readings: new Map(),
        missing: new Set<string>(),
        viewer: null,
        attempted: 0,
        failures: [],
      };
    },
    clearWatch: async () => undefined,
    now: () => h.world.now,
    sleep: async (ms) => {
      delays.push(ms);
      if (delays.length >= 4) controller.abort();
    },
    startDelayMs: 1,
  });
  await poller.run(controller.signal);
  expect(delays).toEqual([1, WATCH.pollMs, WATCH.pollMs, WATCH.pollMs]);
  expect(reads).toBe(3);
});

test("a spent rate limit stops the reads until GitHub says it returns; waiting messages still go", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "pass", passed: 9 }));
  await poller.tick();
  h.world.now += MINUTE;
  h.see(REF, snap({ checks: "fail", failed: ["Build"] }));
  await poller.tick();
  h.world.readings.clear();
  h.world.readFailures = [
    { ok: false, reason: "failed", message: "gh: API rate limit exceeded for user ID 1." },
  ];
  h.world.resetAt = h.world.now + 30 * MINUTE;
  h.world.now += MINUTE;
  await poller.tick();
  const reads = h.world.reads.length;
  for (let minute = 2; minute < 30; minute++) {
    h.world.now += MINUTE;
    await poller.tick();
  }
  expect(h.world.reads).toHaveLength(reads);
  // The failure found before the limit was waiting for the send window: it went out meanwhile.
  expect(h.messages()).toHaveLength(2);
  h.world.readFailures = [];
  h.world.now += MINUTE;
  await poller.tick();
  expect(h.world.reads).toHaveLength(reads + 1);
});

test("many watched refs are read in one call for all of them", async () => {
  const h = harness();
  for (const [index, ref] of ["a/b#1", "a/b#2", "c/d#3"].entries()) {
    await h.watch(`ses_${index}`, ref, "pr", ALL);
    h.see(ref, snap());
  }
  await h.poller().tick();
  expect(h.world.reads).toHaveLength(1);
  expect(h.world.reads[0]?.sort()).toEqual(["a/b#1", "a/b#2", "c/d#3"]);
  expect(await h.states().list()).toHaveLength(3);
});

const KEY = REF.toLowerCase();
const GONE_TEXT = [
  `Watch update for ${REF} (pull request): no longer readable (watching stopped). ${URL679}`,
  NOTICE,
].join("\n");

/** The repository answers null for the ref: a definite miss. */
function vanish(h: Harness) {
  h.world.readings.delete(KEY);
  h.world.missing.add(KEY);
}

test("an item that stays unreadable ends the watch after ten misses, with one last message", async () => {
  const h = harness();
  const poller = await baseline(h);
  vanish(h);
  for (let miss = 1; miss < MAX_MISSES; miss++) {
    h.world.now += MINUTE;
    await poller.tick();
    expect((await h.states().get("ses_1", REF))?.misses).toBe(miss);
  }
  expect(h.messages()).toEqual([]);
  expect(await h.index().list()).toHaveLength(1);
  h.world.now += MINUTE;
  expect((await poller.tick()).sent).toBe(1);
  expect(h.messages()).toHaveLength(1);
  expect(h.messages()[0]?.text).toBe(GONE_TEXT);
  expect(h.world.cleared).toEqual([["ses_1", REF]]);
  expect(await h.index().list()).toEqual([]);
  expect(await h.states().list()).toEqual([]);
  h.world.now += MINUTE;
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
});

test("one good reading resets the miss count", async () => {
  const h = harness();
  const poller = await baseline(h);
  vanish(h);
  for (let miss = 1; miss < MAX_MISSES; miss++) {
    h.world.now += MINUTE;
    await poller.tick();
  }
  expect((await h.states().get("ses_1", REF))?.misses).toBe(MAX_MISSES - 1);
  // It is back for one poll.
  h.see(REF, snap());
  h.world.missing.delete(KEY);
  h.world.now += MINUTE;
  await poller.tick();
  expect((await h.states().get("ses_1", REF))?.misses).toBe(0);
  vanish(h);
  for (let miss = 1; miss < MAX_MISSES; miss++) {
    h.world.now += MINUTE;
    await poller.tick();
  }
  expect(await h.index().list()).toHaveLength(1);
  expect(h.messages()).toEqual([]);
  h.world.now += MINUTE;
  await poller.tick();
  expect(h.messages()).toHaveLength(1);
  expect(await h.index().list()).toEqual([]);
});

test("a failing gh or an unreadable repository never counts as a miss", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.readings.delete(KEY);
  // gh fails: no reading, no definite miss.
  h.world.readFailures = [{ ok: false, reason: "failed", message: "HTTP 502" }];
  for (let tick = 0; tick < 3 * MAX_MISSES; tick++) {
    h.world.now += MINUTE;
    await poller.tick();
  }
  expect((await h.states().get("ses_1", REF))?.misses).toBe(0);
  // The repository did not answer for it at all (neither a reading nor a definite miss): the same.
  h.world.readFailures = [];
  for (let tick = 0; tick < 3 * MAX_MISSES; tick++) {
    h.world.now += MINUTE;
    await poller.tick();
  }
  expect((await h.states().get("ses_1", REF))?.misses).toBe(0);
  expect(await h.index().list()).toHaveLength(1);
  expect(h.messages()).toEqual([]);
  // A failure in the middle of a streak neither adds to it nor resets it.
  vanish(h);
  for (let miss = 1; miss <= 4; miss++) {
    h.world.now += MINUTE;
    await poller.tick();
  }
  h.world.missing.delete(KEY);
  h.world.readFailures = [{ ok: false, reason: "failed", message: "HTTP 502" }];
  h.world.now += MINUTE;
  await poller.tick();
  expect((await h.states().get("ses_1", REF))?.misses).toBe(4);
});

test("the last message of a vanished item waits for the send window like any other change", async () => {
  const h = harness();
  const poller = await baseline(h);
  h.world.now += 1000;
  h.see(REF, snap({ comments: 1, lastCommentBy: "alice" }));
  await poller.tick();
  const sentAt = h.world.now;
  expect(h.messages()).toHaveLength(1);
  vanish(h);
  for (let miss = 1; miss <= MAX_MISSES; miss++) {
    h.world.now += 1000;
    await poller.tick();
  }
  expect(h.messages()).toHaveLength(1);
  expect(await h.states().get("ses_1", REF)).toMatchObject({
    terminal: "gone",
    pending: { gone: true },
  });
  // Nothing is read for it meanwhile.
  const reads = h.world.reads.length;
  h.world.now += 1000;
  await poller.tick();
  expect(h.world.reads).toHaveLength(reads);
  h.world.now = sentAt + WATCH.minGapMs;
  await poller.tick();
  expect(h.messages()).toHaveLength(2);
  expect(h.messages()[1]?.text).toBe(GONE_TEXT);
  expect(await h.index().list()).toEqual([]);
});

test("an archived session's watches are cleared from its record, best effort; a gone session's are not", async () => {
  const h = harness();
  await h.watch("ses_1", REF, "pr", ALL);
  await h.watch("ses_1", "owner/repo#12", "issue", ["comment", "close"]);
  // The record holds both links (watch replaces the session's record with one).
  h.world.sessions.set("ses_1", {
    id: "ses_1",
    metadata: {
      [WORK_KEY]: {
        v: 1,
        sessionID: "ses_1",
        rev: 1,
        links: [
          { ref: REF, kind: "pr", title: "t", added: 1, watch: ALL },
          {
            ref: "owner/repo#12",
            kind: "issue",
            title: "t",
            added: 1,
            watch: ["comment", "close"],
          },
        ],
        needs: [],
      },
    },
    time: { created: T0, updated: T0 },
  });
  h.see(REF, snap());
  const poller = h.poller();
  await poller.tick();
  expect(await h.index().list()).toHaveLength(2);
  h.world.sessions.get("ses_1")!.time.archived = h.world.now;
  await poller.tick();
  expect(
    [...h.world.cleared].sort(
      ([a, refA], [b, refB]) => a.localeCompare(b) || refA.localeCompare(refB),
    ),
  ).toEqual([
    ["ses_1", "owner/repo#12"],
    ["ses_1", REF],
  ]);
  expect(await h.index().list()).toEqual([]);
  expect(await h.states().list()).toEqual([]);

  // A clear that fails does not stop the entries from going.
  const failing = harness();
  await failing.watch("ses_1", REF, "pr", ALL);
  failing.see(REF, snap());
  const other = failing.poller();
  await other.tick();
  failing.world.sessions.get("ses_1")!.time.archived = failing.world.now;
  failing.world.clearError = new Error("service down");
  await other.tick();
  expect(failing.world.cleared).toEqual([]);
  expect(await failing.index().list()).toEqual([]);
  expect(await failing.states().list()).toEqual([]);

  // A session that is gone has no record to clear.
  const gone = harness();
  await gone.watch("ses_1", REF, "pr", ALL);
  gone.see(REF, snap());
  const third = gone.poller();
  await third.tick();
  gone.world.sessions.delete("ses_1");
  await third.tick();
  expect(gone.world.cleared).toEqual([]);
  expect(await gone.index().list()).toEqual([]);

  // Nothing resumes on an unarchive: the entries are gone, the agent re-arms with edit_work_items.
  h.world.sessions.get("ses_1")!.time.archived = undefined;
  await poller.tick();
  expect(h.world.reads).toHaveLength(1);
});
