import { expect, test } from "bun:test";
import { createWorkCache, type Cached } from "./cache";
import { LINK_CACHE_MS } from "./shared";

function clock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

test("a value is served from cache for LINK_CACHE_MS and reloaded after it", async () => {
  const time = clock();
  const cache = createWorkCache({ now: time.now, ttlMs: () => LINK_CACHE_MS });
  let loads = 0;
  const load = async (keys: string[]) => {
    loads++;
    return new Map(keys.map((key) => [key, `${key}:${loads}`]));
  };
  const first = await cache.read(["a"], load);
  expect(first.get("a")).toEqual({ value: "a:1", stale: false });
  // Inside the TTL: no load.
  time.advance(LINK_CACHE_MS - 1);
  expect((await cache.read(["a"], load)).get("a")).toEqual({ value: "a:1", stale: false });
  expect(loads).toBe(1);
  // At the TTL the key is reloaded.
  time.advance(1);
  expect((await cache.read(["a"], load)).get("a")).toEqual({ value: "a:2", stale: false });
  expect(loads).toBe(2);
});

test("a key that has no value is absent, and only due keys are passed to load", async () => {
  const time = clock();
  const cache = createWorkCache({ now: time.now, ttlMs: () => LINK_CACHE_MS });
  const seen: string[][] = [];
  const load = async (keys: string[]) => {
    seen.push(keys);
    return new Map(keys.filter((key) => key !== "bad").map((key) => [key, key.toUpperCase()]));
  };
  const first = await cache.read(["a", "bad"], load);
  expect([...first.keys()]).toEqual(["a"]);
  expect(seen).toEqual([["a", "bad"]]);
  // The good key is fresh inside the TTL; the key with no value is asked for again.
  time.advance(LINK_CACHE_MS - 1);
  const again = await cache.read(["a", "bad"], load);
  expect([...again.keys()]).toEqual(["a"]);
  expect(seen).toHaveLength(2);
  expect(seen[1]).toEqual(["bad"]);
  // After the TTL the good key is due too.
  time.advance(1);
  await cache.read(["a", "bad"], load);
  expect(seen[2]).toEqual(["a", "bad"]);
});

test("concurrent callers share one in-flight read per key", async () => {
  const cache = createWorkCache({ now: () => 5_000, ttlMs: () => LINK_CACHE_MS });
  let loads = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const load = async (keys: string[]) => {
    loads++;
    await gate;
    return new Map(keys.map((key) => [key, key.toUpperCase()]));
  };
  const one = cache.read(["a"], load);
  const two = cache.read(["a"], load);
  const three = cache.read(["b", "a"], load);
  release();
  const [r1, r2, r3] = await Promise.all([one, two, three]);
  expect(loads).toBe(2); // "a" once, then "b" once for the third caller
  expect(r1.get("a")?.value).toBe("A");
  expect(r2.get("a")?.value).toBe("A");
  expect(r3.get("a")?.value).toBe("A");
  expect(r3.get("b")?.value).toBe("B");
});

test("a failed refresh keeps the last value marked stale, and the next read retries", async () => {
  const time = clock();
  const cache = createWorkCache({ now: time.now, ttlMs: () => LINK_CACHE_MS });
  let fail = false;
  let loads = 0;
  const load = async (keys: string[]) => {
    loads++;
    if (fail) return new Map<string, string>();
    return new Map(keys.map((key) => [key, "good"]));
  };
  expect((await cache.read(["a"], load)).get("a")).toEqual({ value: "good", stale: false });
  fail = true;
  time.advance(LINK_CACHE_MS);
  const stale: Cached<string> | undefined = (await cache.read(["a"], load)).get("a");
  expect(stale).toEqual({ value: "good", stale: true });
  // While it stays stale it is due again: the next read tries once more, never serving silently as fresh.
  time.advance(1);
  expect((await cache.read(["a"], load)).get("a")).toEqual({ value: "good", stale: true });
  expect(loads).toBe(3);
  // The next success makes it fresh again.
  fail = false;
  expect((await cache.read(["a"], load)).get("a")).toEqual({ value: "good", stale: false });
  expect(loads).toBe(4);
  expect((await cache.read(["a"], load)).get("a")).toEqual({ value: "good", stale: false });
  expect(loads).toBe(4);
});

test("a rejected load counts as a failure and never rejects the reader", async () => {
  const time = clock();
  const cache = createWorkCache({ now: time.now, ttlMs: () => LINK_CACHE_MS });
  const load = async (keys: string[]) => new Map(keys.map((key) => [key, 1]));
  await cache.read(["a"], load);
  time.advance(LINK_CACHE_MS);
  const result = await cache.read(["a"], async () => {
    throw new Error("boom");
  });
  expect(result.get("a")).toEqual({ value: 1, stale: true });
  const empty = await cache.read(["never"], async () => {
    throw new Error("boom");
  });
  expect(empty.size).toBe(0);
  // Nothing was cached for the never-read key: it stays absent.
  expect((await cache.read(["never"], async () => new Map())).size).toBe(0);
});

test("peek returns whatever is cached without loading", async () => {
  const cache = createWorkCache({ now: () => 1, ttlMs: () => LINK_CACHE_MS });
  expect(cache.peek(["a"]).size).toBe(0);
  await cache.read(["a"], async (keys) => new Map(keys.map((key) => [key, 9])));
  expect(cache.peek<number>(["a"]).get("a")).toEqual({ value: 9, stale: false });
  cache.clear();
  expect(cache.peek(["a"]).size).toBe(0);
});
