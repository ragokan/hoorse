import { expect, test } from "bun:test";
import { createWorkCache } from "../work/cache";
import type { GhFailure, GhOk } from "../work/gh";
import { memoryStorage } from "./fixtures";
import { createReader, KEPT_SLOTS } from "./reader";

const MINE = "board:mine:1000:0";
const PROJECT = "board:project:acme-co/projects/1";
const HOUR = 3_600_000;

/** A reader on a private cache, a clock the test moves, and a counting loader. */
function setup(clock = { t: 1_000_000 }) {
  const now = () => clock.t;
  const cache = createWorkCache({ now, ttlMs: () => 55_000 });
  const storage = memoryStorage();
  const reader = createReader(cache, new Map(), {
    now,
    reuseMs: 60_000,
    keep: { storage, slots: KEPT_SLOTS },
  });
  let loads = 0;
  const gate: { open?: () => void } = {};
  const load =
    (value: unknown = { n: 1 }, wait = false) =>
    async (): Promise<GhOk<unknown> | GhFailure> => {
      loads++;
      if (wait) await new Promise<void>((done) => (gate.open = done));
      return { ok: true, value };
    };
  return { clock, reader, storage, loads: () => loads, load, gate, cache, now };
}
const kept = () => ({ keep: (value: unknown): value is unknown => value !== undefined });

test("a fresh read skips the cached answer and reads again", async () => {
  const h = setup();
  await h.reader.read(MINE, 55_000, h.load({ n: 1 }), kept());
  const cached = await h.reader.read(MINE, 55_000, h.load({ n: 2 }), kept());
  expect(h.loads()).toBe(1);
  expect(cached).toMatchObject({ ok: true, value: { n: 1 } });
  const again = await h.reader.read(MINE, 55_000, h.load({ n: 2 }), { ...kept(), fresh: true });
  expect(h.loads()).toBe(2);
  expect(again).toMatchObject({ ok: true, value: { n: 2 }, stale: false });
});

test("a fresh read joins a read already running instead of starting another", async () => {
  const h = setup();
  const first = h.reader.read(MINE, 55_000, h.load({ n: 1 }, true), kept());
  await Bun.sleep(0);
  const joined = h.reader.read(MINE, 55_000, h.load({ n: 2 }), { ...kept(), fresh: true });
  await Bun.sleep(0);
  h.gate.open?.();
  expect(await first).toMatchObject({ ok: true, value: { n: 1 } });
  expect(await joined).toMatchObject({ ok: true, value: { n: 1 } });
  expect(h.loads()).toBe(1);
});

test("a read of a kept slot is an ask, written at most hourly; a fresh read is not", async () => {
  const h = setup();
  const asked = () => h.storage.writes.filter((key) => key === "board/asked/v1/board:mine:");
  await h.reader.read(MINE, 55_000, h.load(), kept());
  expect(asked()).toHaveLength(1);
  expect(await h.reader.askedAt("board:mine:")).toBe(1_000_000);
  h.clock.t += 59 * 60_000;
  await h.reader.read(MINE, 55_000, h.load(), kept());
  expect(asked()).toHaveLength(1);
  // The ask itself is remembered when it isn't written.
  expect(await h.reader.askedAt("board:mine:")).toBe(1_000_000 + 59 * 60_000);
  h.clock.t += 2 * 60_000;
  await h.reader.read(MINE, 55_000, h.load(), kept());
  expect(asked()).toHaveLength(2);
  h.clock.t += 10 * HOUR;
  await h.reader.read(MINE, 55_000, h.load(), { ...kept(), fresh: true });
  expect(asked()).toHaveLength(2);
  expect(await h.reader.askedAt("board:mine:")).toBe(1_000_000 + 59 * 60_000 + 2 * 60_000);
});

test("a read of a key outside the kept slots is not an ask", async () => {
  const h = setup();
  await h.reader.read("board:item:acme/widget#1", 55_000, h.load());
  expect(h.storage.writes.filter((key) => key.startsWith("board/asked/"))).toEqual([]);
  expect(await h.reader.askedAt("board:mine:")).toBeUndefined();
});

test("the last ask outlives a restart", async () => {
  const h = setup();
  await h.reader.read(PROJECT, 55_000, h.load(), kept());
  await Bun.sleep(0);
  const next = createReader(createWorkCache({ now: h.now }), new Map(), {
    now: h.now,
    keep: { storage: h.storage, slots: KEPT_SLOTS },
  });
  expect(await next.askedAt("board:project:")).toBe(1_000_000);
  expect(await next.askedAt("board:mine:")).toBeUndefined();
});

test("kept() lists the slots that hold a reading, with its key, whatever its age", async () => {
  const h = setup();
  expect(await h.reader.kept()).toEqual([]);
  await h.reader.read(MINE, 55_000, h.load(), kept());
  await h.reader.read(PROJECT, 55_000, h.load(), kept());
  await Bun.sleep(0);
  expect(await h.reader.kept()).toEqual([
    { slot: "board:project:", key: PROJECT },
    { slot: "board:mine:", key: MINE },
  ]);
  // Two days on, the reading is too old to show, and still listed: it is what the refresh brings back.
  h.clock.t += 2 * 24 * HOUR;
  expect(await h.reader.kept()).toHaveLength(2);
  // A restart lists what storage holds.
  const next = createReader(createWorkCache({ now: h.now }), new Map(), {
    now: h.now,
    keep: { storage: h.storage, slots: KEPT_SLOTS },
  });
  expect(await next.kept()).toHaveLength(2);
});

test("readAt() is when the last good read of a key began, and is shared by readers of one cache", async () => {
  const h = setup();
  expect(h.reader.readAt(MINE)).toBeUndefined();
  await h.reader.read(MINE, 55_000, h.load(), kept());
  expect(h.reader.readAt(MINE)).toBe(1_000_000);
  const other = createReader(h.cache, new Map(), { now: h.now });
  expect(other.readAt(MINE)).toBe(1_000_000);
  h.clock.t += 5 * 60_000;
  await h.reader.read(MINE, 55_000, h.load(), { ...kept(), fresh: true });
  expect(other.readAt(MINE)).toBe(1_000_000 + 5 * 60_000);
  h.reader.forget("board:mine:");
  expect(other.readAt(MINE)).toBeUndefined();
});

test("readers of one cache share what is kept and when it was asked, as every Location's reader and the refresh loop's do", async () => {
  const h = setup();
  const other = createReader(h.cache, new Map(), {
    now: h.now,
    reuseMs: 60_000,
    keep: { storage: h.storage, slots: KEPT_SLOTS },
  });
  // The other reader loaded the (empty) slots before this one read anything.
  expect(await other.kept()).toEqual([]);
  await h.reader.read(MINE, 55_000, h.load(), kept());
  await Bun.sleep(0);
  expect(await other.kept()).toEqual([{ slot: "board:mine:", key: MINE }]);
  expect(await other.askedAt("board:mine:")).toBe(1_000_000);
  // A forget through one is a forget for both.
  h.reader.forget("board:mine:");
  expect(await other.kept()).toEqual([]);
});

test("a read of a new key is written to the ask record at once, the same key at most hourly", async () => {
  const h = setup();
  const asked = () => h.storage.writes.filter((key) => key === "board/asked/v1/board:mine:");
  await h.reader.read("board:mine:1000:0", 55_000, h.load(), kept());
  h.clock.t += 60_000;
  await h.reader.read("board:mine:1000:0", 55_000, h.load(), kept());
  expect(asked()).toHaveLength(1);
  // Another day's key: the refresh must follow it now, not in an hour.
  await h.reader.read("board:mine:86401000:0", 55_000, h.load(), kept());
  expect(asked()).toHaveLength(2);
});
