import { expect, test } from "bun:test";
import { memoryStorage } from "../runtime/fixtures/storage";
import type { WatchSnapshot } from "./watch-diff";
import {
  claimSend,
  completeSend,
  emptyWatchState,
  MAX_STATE_ROWS,
  readWatchState,
  releaseClaim,
  watchStateKey,
  watchStateStore,
  type WatchState,
} from "./watch-state";

const entry = { sessionID: "ses_1", ref: "Owner/Repo#7", kind: "pr" as const };
const snapshot: WatchSnapshot = {
  state: "open",
  checks: "pass",
  failed: [],
  review: "approved",
  status: null,
  comments: 2,
  lastCommentBy: "alice",
  passed: 9,
  total: 9,
  head: "abc123",
  pending: 0,
  thread: [{ id: "IC_1", by: "bob", made: 10, at: 20, edited: 20 }],
  reviews: [{ id: "PRR_1", by: null, made: 30, at: 30, verdict: "changes" }],
};

function store() {
  const data = new Map<string, unknown>();
  return { data, store: watchStateStore({ storage: memoryStorage(data) }) };
}

function full(): WatchState {
  return {
    ...emptyWatchState(entry, 100),
    url: "https://github.com/Owner/Repo/pull/7",
    snapshot,
    pending: {
      checks: { state: "fail", failed: ["Build"], passed: 1, total: 2 },
      review: "changes",
      comments: { added: 2, by: "bob" },
      edited: { count: 1, by: "carol" },
      reviews: { added: 3, by: null, verdict: "commented" },
      merged: true,
    },
    terminal: "merged",
    lastSentAt: 50,
    claim: { owner: "o", id: "msg_1", at: 90, previousSentAt: 40 },
    updated: 100,
  };
}

test("keys are under the versioned prefix, one per session and case-insensitive ref", () => {
  expect(watchStateKey("ses_1", "Owner/Repo#7")).toBe("work/watch-state/v1/ses_1/owner%2Frepo%237");
  expect(watchStateKey("ses_1", "owner/repo#7")).toBe(watchStateKey("ses_1", "OWNER/REPO#7"));
  expect(watchStateKey("a/b", "x#1")).toBe("work/watch-state/v1/a%2Fb/x%231");
});

test("a state round-trips through storage", async () => {
  const { store: states } = store();
  await states.update("ses_1", entry.ref, () => full());
  expect(await states.get("ses_1", "owner/repo#7")).toEqual(full());
});

test("the miss count and a watch that ended unreadable round-trip; a bad count reads as none", async () => {
  const { store: states } = store();
  const gone: WatchState = { ...full(), misses: 10, terminal: "gone", pending: { gone: true } };
  await states.update("ses_1", entry.ref, () => gone);
  expect(await states.get("ses_1", "owner/repo#7")).toEqual(gone);
  expect(emptyWatchState(entry, 1).misses).toBe(0);
  expect(readWatchState({ ...full(), misses: "many" })?.misses).toBe(0);
  expect(readWatchState({ ...full(), misses: -3 })?.misses).toBe(0);
  // A state written before misses existed reads with none.
  const { misses: _omitted, ...old } = full();
  expect(readWatchState(old)?.misses).toBe(0);
});

test("the reader drops what does not parse, part by part, and clamps what it keeps", () => {
  expect(readWatchState(null)).toBeNull();
  expect(readWatchState("x")).toBeNull();
  expect(readWatchState([])).toBeNull();
  expect(readWatchState({ ...full(), v: 2 })).toBeNull();
  expect(readWatchState({ ...full(), sessionID: "" })).toBeNull();
  expect(readWatchState({ ...full(), ref: 4 })).toBeNull();
  expect(readWatchState({ ...full(), kind: "other" })).toBeNull();
  const odd = readWatchState({
    v: 1,
    sessionID: "ses_1",
    ref: "a/b#1",
    kind: "issue",
    url: 4,
    snapshot: { state: "weird" },
    pending: {
      checks: { state: "pending" },
      review: "required",
      comments: { added: -3, by: 7 },
      merged: "yes",
      closed: true,
    },
    terminal: "vanished",
    lastSentAt: "later",
    claim: { owner: "o" },
  });
  expect(odd).toEqual({
    v: 1,
    sessionID: "ses_1",
    ref: "a/b#1",
    kind: "issue",
    url: null,
    snapshot: null,
    pending: { closed: true },
    terminal: null,
    misses: 0,
    lastSentAt: 0,
    claim: null,
    updated: 0,
  });
  const clamped = readWatchState({
    ...full(),
    url: "u".repeat(900),
    snapshot: {
      ...snapshot,
      failed: ["a", "b", "c", "d"],
      comments: 1e12,
      lastCommentBy: "l".repeat(900),
      status: "s".repeat(900),
    },
    pending: { comments: { added: 1e12, by: "b".repeat(900) } },
  });
  expect(clamped?.url).toHaveLength(300);
  expect(clamped?.snapshot?.failed).toEqual(["a", "b", "c"]);
  expect(clamped?.snapshot?.comments).toBe(1_000_000);
  expect(clamped?.snapshot?.lastCommentBy).toHaveLength(100);
  expect(clamped?.snapshot?.status).toHaveLength(60);
  // A snapshot without a status, or with one that is not text, reads as none.
  const { status: _, ...bare } = snapshot;
  expect(readWatchState({ ...full(), snapshot: bare })?.snapshot?.status).toBeNull();
  expect(
    readWatchState({ ...full(), snapshot: { ...bare, status: 5 } })?.snapshot?.status,
  ).toBeNull();
  expect(clamped?.pending.comments?.added).toBe(1_000_000);
  expect(clamped?.pending.comments?.by).toHaveLength(100);
});

test("a stored value that is not a state is skipped by the list", async () => {
  const { data, store: states } = store();
  data.set(watchStateKey("ses_1", "a/b#1"), { junk: true });
  await states.update("ses_2", "a/b#2", () =>
    emptyWatchState({ sessionID: "ses_2", ref: "a/b#2", kind: "pr" }, 1),
  );
  expect((await states.list()).map((state) => state.ref)).toEqual(["a/b#2"]);
  expect(await states.get("ses_1", "a/b#1")).toBeNull();
});

test("update can leave a state alone, replace it or remove it, and reports what is stored", async () => {
  const { store: states } = store();
  expect(await states.update("ses_1", "a/b#1", () => undefined)).toBeNull();
  expect(await states.get("ses_1", "a/b#1")).toBeNull();
  const made = await states.update("ses_1", "a/b#1", (current) => {
    expect(current).toBeNull();
    return emptyWatchState({ sessionID: "ses_1", ref: "a/b#1", kind: "pr" }, 5);
  });
  expect(made?.updated).toBe(5);
  const same = await states.update("ses_1", "a/b#1", () => undefined);
  expect(same?.updated).toBe(5);
  expect(await states.update("ses_1", "a/b#1", () => null)).toBeNull();
  expect(await states.get("ses_1", "a/b#1")).toBeNull();
});

test("remove and removeSession leave other sessions alone", async () => {
  const { store: states } = store();
  for (const [sessionID, ref] of [
    ["ses_1", "a/b#1"],
    ["ses_1", "a/b#2"],
    ["ses_2", "a/b#1"],
  ] as const)
    await states.update(sessionID, ref, () => emptyWatchState({ sessionID, ref, kind: "pr" }, 1));
  await states.remove("ses_1", "A/B#1");
  expect((await states.list()).map((state) => `${state.sessionID} ${state.ref}`).sort()).toEqual([
    "ses_1 a/b#2",
    "ses_2 a/b#1",
  ]);
  await states.removeSession("ses_1");
  expect((await states.list()).map((state) => state.sessionID)).toEqual(["ses_2"]);
});

test("the list is bounded", async () => {
  const { data, store: states } = store();
  for (let index = 0; index < MAX_STATE_ROWS + 50; index++) {
    const ref = `a/b#${index + 1}`;
    data.set(
      watchStateKey("ses_1", ref),
      emptyWatchState({ sessionID: "ses_1", ref, kind: "pr" }, 1),
    );
  }
  expect(await states.list()).toHaveLength(MAX_STATE_ROWS);
});

const never = () => Promise.resolve();

async function seeded(over: Partial<WatchState> = {}) {
  const made = store();
  await made.store.update("ses_1", entry.ref, () => ({
    ...emptyWatchState(entry, 1),
    pending: { merged: true },
    ...over,
  }));
  return made.store;
}

test("claimSend reserves lastSentAt and the claim, and reads them back", async () => {
  const states = await seeded({ lastSentAt: 7 });
  const result = await claimSend(states, "ses_1", entry.ref, {
    owner: "a",
    id: "msg_a",
    now: 1000,
    settle: never,
    due: () => true,
  });
  expect(result.result).toBe("claimed");
  expect(result.claim).toEqual({ owner: "a", id: "msg_a", at: 1000, previousSentAt: 7 });
  expect(await states.get("ses_1", entry.ref)).toMatchObject({
    lastSentAt: 1000,
    claim: result.claim,
  });
});

test("claimSend: not due, busy, gone", async () => {
  const states = await seeded();
  expect(
    (
      await claimSend(states, "ses_1", entry.ref, {
        owner: "a",
        id: "x",
        now: 1,
        settle: never,
        due: () => false,
      })
    ).result,
  ).toBe("not-due");
  expect((await states.get("ses_1", entry.ref))?.claim).toBeNull();
  expect(
    (
      await claimSend(states, "ses_9", "a/b#1", {
        owner: "a",
        id: "x",
        now: 1,
        settle: never,
        due: () => true,
      })
    ).result,
  ).toBe("gone");
  const first = await claimSend(states, "ses_1", entry.ref, {
    owner: "a",
    id: "x",
    now: 1,
    settle: never,
    due: () => true,
  });
  expect(first.result).toBe("claimed");
  const second = await claimSend(states, "ses_1", entry.ref, {
    owner: "b",
    id: "y",
    now: 2,
    settle: never,
    due: () => true,
  });
  expect(second).toEqual({ result: "busy", claim: null });
  // Even its own claim is busy: finishing or recovering it is the poller's call.
  const again = await claimSend(states, "ses_1", entry.ref, {
    owner: "a",
    id: "z",
    now: 3,
    settle: never,
    due: () => true,
  });
  expect(again.result).toBe("busy");
});

test("claimSend loses when another poller's claim lands during the settle", async () => {
  const states = await seeded();
  const result = await claimSend(states, "ses_1", entry.ref, {
    owner: "a",
    id: "msg_a",
    now: 1000,
    due: () => true,
    settle: async () => {
      await states.update("ses_1", entry.ref, (current) => {
        if (!current) throw new Error("Missing watch state");
        return { ...current, claim: { owner: "b", id: "msg_b", at: 1001, previousSentAt: 0 } };
      });
    },
  });
  expect(result).toEqual({ result: "busy", claim: null });
  // A state removed during the settle is gone.
  const gone = await seeded();
  const lost = await claimSend(gone, "ses_1", entry.ref, {
    owner: "a",
    id: "msg_a",
    now: 1000,
    due: () => true,
    settle: () => gone.remove("ses_1", entry.ref),
  });
  expect(lost.result).toBe("gone");
});

test("completeSend and releaseClaim only act for the claim they hold", async () => {
  const states = await seeded({ lastSentAt: 7 });
  const { claim } = await claimSend(states, "ses_1", entry.ref, {
    owner: "a",
    id: "msg_a",
    now: 1000,
    settle: never,
    due: () => true,
  });
  const stranger = { owner: "b", id: "msg_other", at: 1000, previousSentAt: 0 };
  expect(await completeSend(states, "ses_1", entry.ref, stranger, 2000)).toMatchObject({ claim });
  expect(await releaseClaim(states, "ses_1", entry.ref, stranger, 2000)).toMatchObject({ claim });
  const released = await releaseClaim(states, "ses_1", entry.ref, claim!, 2000);
  expect(released).toMatchObject({ claim: null, lastSentAt: 7, pending: { merged: true } });
  const again = await claimSend(states, "ses_1", entry.ref, {
    owner: "a",
    id: "msg_a2",
    now: 3000,
    settle: never,
    due: () => true,
  });
  const done = await completeSend(states, "ses_1", entry.ref, again.claim!, 4000);
  expect(done).toMatchObject({ claim: null, pending: {}, lastSentAt: 3000, updated: 4000 });
  expect(await completeSend(states, "ses_9", "a/b#1", again.claim!, 4000)).toBeNull();
});
