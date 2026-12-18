import { expect, test } from "bun:test";
import { createWorkCache, type Cached, FAILURE_BACKOFF_MS, WORK_CACHE_MAX_ENTRIES } from "./cache";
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
  // The good key is fresh inside the TTL; the failed key is backed off for 15 s.
  time.advance(FAILURE_BACKOFF_MS - 1);
  const again = await cache.read(["a", "bad"], load);
  expect([...again.keys()]).toEqual(["a"]);
  expect(seen).toHaveLength(1);
  // At 15 s the failed key is asked for again on its own; "a" is still fresh.
  time.advance(1);
  await cache.read(["a", "bad"], load);
  expect(seen[1]).toEqual(["bad"]);
  // "a" is still fresh 1 ms later and "bad" is inside its new backoff: neither is read.
  time.advance(1);
  await cache.read(["a", "bad"], load);
  expect(seen).toHaveLength(2);
  // At 30 s the failed key is retried again; "a" is still fresh (age 30 s < 60 s).
  time.advance(FAILURE_BACKOFF_MS - 1);
  await cache.read(["a", "bad"], load);
  expect(seen[2]).toEqual(["bad"]);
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

test("a failed refresh keeps the last value marked stale and is not retried within 15 s", async () => {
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
  expect(loads).toBe(2);
  // Inside the backoff: the stale value is served without another load.
  time.advance(FAILURE_BACKOFF_MS - 1);
  expect((await cache.read(["a"], load)).get("a")).toEqual({ value: "good", stale: true });
  expect(loads).toBe(2);
  // At the backoff the key is retried; it fails again (backoff restarts) still serving the old value.
  time.advance(1);
  expect((await cache.read(["a"], load)).get("a")).toEqual({ value: "good", stale: true });
  expect(loads).toBe(3);
  time.advance(FAILURE_BACKOFF_MS - 1);
  expect((await cache.read(["a"], load)).get("a")).toEqual({ value: "good", stale: true });
  expect(loads).toBe(3);
  // The next retry succeeds: fresh again, and the backoff is over.
  fail = false;
  time.advance(1);
  expect((await cache.read(["a"], load)).get("a")).toEqual({ value: "good", stale: false });
  expect(loads).toBe(4);
  expect((await cache.read(["a"], load)).get("a")).toEqual({ value: "good", stale: false });
  expect(loads).toBe(4);
});

test("a key with no value is remembered as failed and skipped for 15 s, then retried", async () => {
  const time = clock();
  const cache = createWorkCache({ now: time.now, ttlMs: () => LINK_CACHE_MS });
  let loads = 0;
  const load = async (keys: string[]) => {
    loads++;
    if (keys.includes("missing")) return new Map<string, string>();
    return new Map(keys.map((key) => [key, "ok"]));
  };
  expect((await cache.read(["missing"], load)).size).toBe(0);
  expect(loads).toBe(1);
  time.advance(FAILURE_BACKOFF_MS - 1);
  expect((await cache.read(["missing"], load)).size).toBe(0);
  expect(loads).toBe(1);
  time.advance(1);
  expect((await cache.read(["missing"], load)).size).toBe(0);
  expect(loads).toBe(2);
  // Another key read meanwhile is unaffected by the failed key's backoff.
  expect((await cache.read(["other"], load)).get("other")?.value).toBe("ok");
  expect(loads).toBe(3);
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
  // Nothing was cached for the never-read key: it stays absent, and is backed off too.
  let called = 0;
  expect(
    (
      await cache.read(["never"], async () => {
        called++;
        return new Map();
      })
    ).size,
  ).toBe(0);
  expect(called).toBe(0);
});

test("the cache is capped at 2000 entries and drops the oldest settled entries first", async () => {
  expect(WORK_CACHE_MAX_ENTRIES).toBe(2_000);
  const cache = createWorkCache({ now: () => 1, ttlMs: () => LINK_CACHE_MS });
  const keys = Array.from({ length: 2_500 }, (_, index) => `k${index}`);
  await cache.read(keys, async (missing) => new Map(missing.map((key) => [key, key])));
  expect(cache.peek(["k0"]).size).toBe(0);
  expect(cache.peek(["k499"]).size).toBe(0);
  expect(cache.peek(["k500"]).get("k500")?.value).toBe("k500");
  expect(cache.peek(["k2499"]).get("k2499")?.value).toBe("k2499");
  const remaining = keys.filter((key) => cache.peek([key]).size > 0);
  expect(remaining).toHaveLength(2_000);
});

test("an entry that is loading is never evicted by the cap", async () => {
  const cache = createWorkCache({ now: () => 1, ttlMs: () => LINK_CACHE_MS, maxEntries: 3 });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const loading = cache.read(["loading"], async (keys) => {
    await gate;
    return new Map(keys.map((key) => [key, "loaded"]));
  });
  // Fill the cache past its cap while "loading" is in flight.
  await cache.read(["a"], async (keys) => new Map(keys.map((key) => [key, key])));
  await cache.read(["b"], async (keys) => new Map(keys.map((key) => [key, key])));
  await cache.read(["c"], async (keys) => new Map(keys.map((key) => [key, key])));
  expect(cache.peek(["loading"]).size).toBe(0);
  expect(cache.peek(["c"]).size).toBe(1);
  // b is older than c/a... a was oldest and dropped; b and c stay while loading waits.
  expect(cache.peek(["a"]).size).toBe(0);
  expect(cache.peek(["b"]).size).toBe(1);
  release();
  expect((await loading).get("loading")?.value).toBe("loaded");
  expect(cache.peek(["loading"]).get("loading")?.value).toBe("loaded");
  // The cap holds after the load settled: one of the settled entries was dropped (not "loading").
  const present = ["a", "b", "c", "loading"].filter((key) => cache.peek([key]).size > 0);
  expect(present).toHaveLength(3);
  expect(present).toContain("loading");
});

test("peek returns whatever is cached without loading", async () => {
  const cache = createWorkCache({ now: () => 1, ttlMs: () => LINK_CACHE_MS });
  expect(cache.peek(["a"]).size).toBe(0);
  await cache.read(["a"], async (keys) => new Map(keys.map((key) => [key, 9])));
  expect(cache.peek<number>(["a"]).get("a")).toEqual({ value: 9, stale: false });
  cache.clear();
  expect(cache.peek(["a"]).size).toBe(0);
});

test("forget drops the settled entries under a prefix so the next read loads them, and leaves a loading one", async () => {
  const time = clock();
  const cache = createWorkCache({ now: time.now, ttlMs: () => LINK_CACHE_MS });
  let loads = 0;
  const load = async (keys: string[]) => {
    loads++;
    return new Map(keys.map((key) => [key, `${key}:${loads}`]));
  };
  await cache.read(["a", "b"], load);
  cache.forget("a");
  expect(cache.peek(["a"]).size).toBe(0);
  expect((await cache.read(["a", "b"], load)).get("a")?.value).toBe("a:2");
  expect(cache.peek<string>(["b"]).get("b")?.value).toBe("b:1");
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const loading = cache.read(["c"], async (keys) => {
    await gate;
    return new Map(keys.map((key) => [key, "c:loaded"]));
  });
  cache.forget("c");
  release();
  expect((await loading).get("c")?.value).toBe("c:loaded");
  expect(cache.peek<string>(["c"]).get("c")?.value).toBe("c:loaded");
});
