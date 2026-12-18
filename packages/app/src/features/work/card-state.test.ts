// The per-session Work card state: hidden column and unfolded links, kept per session on this device,
// restored by a fresh store over the same storage (a refresh or relaunch), showing the column when nothing
// was saved, bounded to the most recent sessions.
//   nsh test src/features/work/card-state.test.ts
import { expect, test } from "nsh/test";
import {
  createWorkCardStateStore,
  parseCollapsedSections,
  parseWorkCardState,
  WORK_CARD_STATE_KEY,
  WORK_CARD_STATE_LIMIT,
  workCardKey,
  type WorkCardStateStore,
  type WorkCardStorage,
} from "./card-state";

/** The retired device-wide choice earlier builds wrote; a current store leaves it in storage and ignores it. */
const LEGACY_HIDDEN_KEY = "@hoorse:work-card/card-hidden";

/** An in-memory storage whose reads land when released (default: at once, on the next tick). */
// Collapsed sections are one device-wide choice, saved beside the per-session state and restored by a fresh store; a
// choice made before the read lands wins over what it read.
test("a collapsed section is kept for every session and restored after a relaunch", async () => {
  const mem = memory();
  const store = await started(mem.storage);
  expect(store.collapsed("repository")).toBe(false);
  store.toggleCollapsed("repository");
  store.toggleCollapsed("tasks");
  store.toggleCollapsed("tasks");
  expect(store.collapsed("repository")).toBe(true);
  expect(store.collapsed("tasks")).toBe(false);
  await settle();
  expect(JSON.parse(mem.values.get(WORK_CARD_STATE_KEY)!).collapsed).toEqual(["repository"]);
  const relaunched = await started(mem.storage);
  expect(relaunched.collapsed("repository")).toBe(true);
  expect(relaunched.collapsed("links")).toBe(false);
  // A toggle before the read lands wins over the saved choice.
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const slow = memory({ [WORK_CARD_STATE_KEY]: mem.values.get(WORK_CARD_STATE_KEY)! }, gate);
  const early = createWorkCardStateStore(slow.storage);
  early.toggleCollapsed("repository");
  early.toggleCollapsed("links");
  release();
  await settle();
  expect(early.collapsed("repository")).toBe(true);
  expect(early.collapsed("links")).toBe(true);
  // Unknown or malformed values read as nothing collapsed.
  expect([...parseCollapsedSections(JSON.stringify({ version: 1, entries: [], collapsed: ["repository", "nope", 3] }))]).toEqual(["repository"]);
  expect([...parseCollapsedSections("{")]).toEqual([]);
});

function memory(initial: Record<string, string> = {}, gate?: Promise<void>) {
  const values = new Map(Object.entries(initial));
  const listeners: Array<(key: string, value: string | null) => void> = [];
  const storage: WorkCardStorage = {
    getItem: async (key) => {
      await gate;
      return values.get(key) ?? null;
    },
    setItem: async (key, value) => {
      values.set(key, value);
    },
    onChange: (listener) => void listeners.push(listener),
  };
  return { storage, values, emit: (key: string, value: string | null) => listeners.forEach((listener) => listener(key, value)) };
}

async function started(storage: WorkCardStorage, limit?: number): Promise<WorkCardStateStore> {
  const store = createWorkCardStateStore(storage, limit);
  for (let tick = 0; tick < 50 && !store.ready(); tick++) await new Promise((resolve) => setTimeout(resolve, 2));
  expect(store.ready()).toBe(true);
  return store;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test("a session with no saved state shows its column, and the retired device-wide choice is ignored", async () => {
  const mem = memory();
  const store = await started(mem.storage);
  expect(store.hidden("local", "ses_a")).toBe(false);
  expect([...store.unfolded("local", "ses_a")]).toEqual([]);
  // A hidden choice an older build left device-wide does not hide a session now, and stays untouched.
  const legacy = memory({ [LEGACY_HIDDEN_KEY]: "true" });
  const upgraded = await started(legacy.storage);
  expect(upgraded.hidden("local", "ses_a")).toBe(false);
  expect(upgraded.hidden("local", "ses_b")).toBe(false);
  upgraded.setHidden("local", "ses_a", true);
  await settle();
  expect(legacy.values.get(LEGACY_HIDDEN_KEY)).toBe("true");
  // A fresh choice writes only the per-session record, never the retired device key.
  expect(mem.values.has(LEGACY_HIDDEN_KEY)).toBe(false);
  store.setHidden("local", "ses_a", true);
  await settle();
  expect(mem.values.has(LEGACY_HIDDEN_KEY)).toBe(false);
});

test("hidden and unfolded are per session: hiding one session leaves the others showing", async () => {
  const store = await started(memory().storage);
  store.setHidden("local", "ses_a", true);
  store.toggleUnfolded("local", "ses_a", "o/r#1");
  store.toggleUnfolded("local", "ses_b", "o/r#2");
  expect(store.hidden("local", "ses_a")).toBe(true);
  expect([...store.unfolded("local", "ses_a")]).toEqual(["o/r#1"]);
  expect([...store.unfolded("local", "ses_b")]).toEqual(["o/r#2"]);
  expect(store.hidden("local", "ses_b")).toBe(false); // hiding a session does not hide another
  expect(store.hidden("local", "ses_c")).toBe(false);
  // Showing a session again leaves the other hidden.
  store.setHidden("local", "ses_b", false);
  expect(store.hidden("local", "ses_b")).toBe(false);
  expect(store.hidden("local", "ses_a")).toBe(true);
  // The same session id on another host is another session.
  expect([...store.unfolded("other", "ses_a")]).toEqual([]);
  expect(store.hidden("other", "ses_a")).toBe(false);
});

test("a fresh store over the same storage (refresh, relaunch) restores every session's state", async () => {
  const mem = memory();
  const first = await started(mem.storage);
  first.setHidden("local", "ses_b", false);
  first.setHidden("local", "ses_a", true);
  first.toggleUnfolded("local", "ses_a", "o/r#1");
  first.toggleUnfolded("local", "ses_a", "o/r#2");
  first.toggleUnfolded("local", "ses_a", "o/r#1"); // folded again
  await settle();
  const second = await started(mem.storage);
  expect(second.hidden("local", "ses_a")).toBe(true); // a session hidden by the user stays hidden after a relaunch
  expect(second.hidden("local", "ses_b")).toBe(false);
  expect(second.hidden("local", "ses_c")).toBe(false); // and a session with no saved choice still shows
  expect([...second.unfolded("local", "ses_a")]).toEqual(["o/r#2"]);
  expect([...second.unfolded("local", "ses_b")]).toEqual([]);
});

test("only the most recent sessions are kept; touching one keeps it", async () => {
  expect(WORK_CARD_STATE_LIMIT).toBe(500);
  const mem = memory();
  const store = await started(mem.storage, 3);
  for (const id of ["a", "b", "c"]) store.toggleUnfolded("local", id, "o/r#1");
  store.toggleUnfolded("local", "a", "o/r#2"); // a is the most recent again
  store.toggleUnfolded("local", "d", "o/r#1"); // pushes out the longest unchanged: b
  expect([...store.snapshot().keys()]).toEqual(["c", "a", "d"].map((id) => workCardKey("local", id)));
  expect([...store.unfolded("local", "b")]).toEqual([]);
  await settle();
  const reloaded = await started(mem.storage, 3);
  expect([...reloaded.snapshot().keys()]).toEqual(["c", "a", "d"].map((id) => workCardKey("local", id)));
});

test("the default bound is 500 sessions, and a longer saved list is trimmed on load", async () => {
  const mem = memory();
  const store = await started(mem.storage);
  for (let n = 0; n < 505; n++) store.toggleUnfolded("local", "ses_" + n, "o/r#1");
  expect(store.snapshot().size).toBe(500);
  expect(store.snapshot().has(workCardKey("local", "ses_4"))).toBe(false);
  expect(store.snapshot().has(workCardKey("local", "ses_5"))).toBe(true);
  const entries = Array.from({ length: 520 }, (_, n) => ["k" + n, { open: ["o/r#1"] }]);
  expect(parseWorkCardState(JSON.stringify({ version: 1, entries })).size).toBe(500);
});

test("a choice made before the saved state lands wins over it, and both are kept", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const saved = JSON.stringify({ version: 1, entries: [[workCardKey("local", "ses_a"), { hidden: true }], [workCardKey("local", "ses_b"), { hidden: true }]] });
  const mem = memory({ [WORK_CARD_STATE_KEY]: saved }, gate);
  const store = createWorkCardStateStore(mem.storage);
  expect(store.ready()).toBe(false);
  store.setHidden("local", "ses_a", false);
  release();
  await started(mem.storage); // wait on a second store over the same storage, then check the first
  for (let tick = 0; tick < 50 && !store.ready(); tick++) await settle();
  expect(store.hidden("local", "ses_a")).toBe(false);
  expect(store.hidden("local", "ses_b")).toBe(true);
  await settle();
  const again = await started(mem.storage);
  expect(again.hidden("local", "ses_a")).toBe(false);
  expect(again.hidden("local", "ses_b")).toBe(true);
});

test("a malformed saved record is treated as nothing saved", async () => {
  for (const raw of ["{", "null", "[]", JSON.stringify({ entries: 3 }), JSON.stringify({ entries: [["k", 5], [7, {}], ["j", { hidden: "yes" }]] })]) {
    expect(parseWorkCardState(raw).size).toBe(0);
  }
  const store = await started(memory({ [WORK_CARD_STATE_KEY]: "{" }).storage);
  expect(store.hidden("local", "ses_a")).toBe(false);
  // The positive: a well-formed record does load.
  expect(parseWorkCardState(JSON.stringify({ entries: [["k", { hidden: true }]] })).get("k")).toEqual({ hidden: true });
});

test("another window's change to the saved state reaches this one", async () => {
  const mem = memory();
  const store = await started(mem.storage);
  mem.emit(WORK_CARD_STATE_KEY, JSON.stringify({ version: 1, entries: [[workCardKey("local", "ses_a"), { open: ["o/r#9"] }]] }));
  expect([...store.unfolded("local", "ses_a")]).toEqual(["o/r#9"]);
  expect(store.hidden("local", "ses_z")).toBe(false);
  // A session hidden in the other window is hidden here; a retired device-wide key is ignored.
  mem.emit(WORK_CARD_STATE_KEY, JSON.stringify({ version: 1, entries: [[workCardKey("local", "ses_z"), { hidden: true }]] }));
  expect(store.hidden("local", "ses_z")).toBe(true);
  expect(store.hidden("local", "ses_a")).toBe(false);
  mem.emit(LEGACY_HIDDEN_KEY, "true");
  expect(store.hidden("local", "ses_a")).toBe(false);
  expect(store.hidden("local", "ses_new")).toBe(false);
});

test("storage that never answers does not hide the card: it draws with the defaults after the wait, and the late read still merges", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const saved = { [WORK_CARD_STATE_KEY]: JSON.stringify({ version: 1, entries: [[workCardKey("local", "ses_a"), { hidden: true }]] }) };
  const { storage } = memory(saved, gate);
  const store = createWorkCardStateStore(storage, undefined, 20);
  expect(store.ready()).toBe(false);
  for (let tick = 0; tick < 100 && !store.ready(); tick++) await new Promise((resolve) => setTimeout(resolve, 2));
  expect(store.ready()).toBe(true);
  expect(store.hidden("local", "ses_a")).toBe(false);
  release();
  for (let tick = 0; tick < 100 && !store.hidden("local", "ses_a"); tick++) await new Promise((resolve) => setTimeout(resolve, 2));
  expect(store.hidden("local", "ses_a")).toBe(true);
});

test("storage that throws, synchronously or not, leaves the store ready with the defaults", async () => {
  const sync: WorkCardStorage = { getItem: () => { throw new Error("no storage"); }, setItem: async () => {} };
  const rejecting: WorkCardStorage = { getItem: () => Promise.reject(new Error("no storage")), setItem: async () => {} };
  for (const storage of [sync, rejecting]) {
    const store = await started(storage);
    expect(store.hidden("local", "ses_a")).toBe(false);
    store.setHidden("local", "ses_a", true);
    expect(store.hidden("local", "ses_a")).toBe(true);
  }
});
