import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { USAGE_MAX_AGE_MS, USAGE_REFRESH_AFTER_MS, UsageCache } from "./usage-cache.js";

const MINUTE = 60_000;

describe("UsageCache", () => {
  let dir: string;
  let now: number;
  const caches: UsageCache[] = [];
  const open = (home = dir) => {
    const cache = new UsageCache(join(home, "usage-cache.sqlite"), () => now);
    caches.push(cache);
    return cache;
  };
  /** An upstream that counts its calls and answers its call number. */
  const upstream = () => {
    const calls = { count: 0 };
    return { calls, fetch: async () => ({ call: ++calls.count }) };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "usage-cache-"));
    now = 1_800_000_000_000;
  });
  afterEach(async () => {
    for (const cache of caches.splice(0)) await cache.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("serves the stored reading under 5 minutes old and calls the upstream over 5 minutes", async () => {
    const cache = open();
    const { calls, fetch } = upstream();
    expect(await cache.read("k", fetch)).toEqual({ value: { call: 1 }, stale: false });
    now += USAGE_MAX_AGE_MS - 1;
    expect(await cache.read("k", fetch)).toMatchObject({ value: { call: 1 }, stale: false });
    expect(calls.count).toBe(1);
    now += 1;
    expect(await cache.read("k", fetch)).toEqual({ value: { call: 2 }, stale: false });
    expect(calls.count).toBe(2);
  });

  test("a refresh under a minute old is served from the store, over a minute it calls the upstream", async () => {
    const cache = open();
    const { calls, fetch } = upstream();
    await cache.read("k", fetch);
    for (let press = 0; press < 5; press++) await cache.read("k", fetch, { refresh: true });
    expect(calls.count).toBe(1);
    now += USAGE_REFRESH_AFTER_MS - 1;
    await cache.read("k", fetch, { refresh: true });
    expect(calls.count).toBe(1);
    now += 1;
    expect(await cache.read("k", fetch, { refresh: true })).toMatchObject({ value: { call: 2 } });
    // The call moved the stored time, so the next press is served again.
    await cache.read("k", fetch, { refresh: true });
    expect(calls.count).toBe(2);
    // A plain read still waits for its own age.
    now += 2 * MINUTE;
    expect(await cache.read("k", fetch)).toMatchObject({ value: { call: 2 } });
  });

  test("keys are read apart", async () => {
    const cache = open();
    const { calls, fetch } = upstream();
    await cache.read("a", fetch);
    await cache.read("b", fetch);
    await cache.read("a", fetch);
    expect(calls.count).toBe(2);
  });

  test("the stored reading survives a restart, and ages across it", async () => {
    const { calls, fetch } = upstream();
    await open().read("k", fetch);
    await caches.pop()!.close();
    now += 4 * MINUTE;
    const restarted = open();
    expect(await restarted.read("k", fetch)).toMatchObject({ value: { call: 1 }, stale: false });
    expect(calls.count).toBe(1);
    now += MINUTE;
    expect(await restarted.read("k", fetch)).toMatchObject({ value: { call: 2 } });
  });

  test("N clients that ask together cost one upstream call", async () => {
    const cache = open();
    let release: () => void = () => {};
    let count = 0;
    const slow = async () => {
      count++;
      await new Promise<void>((resolve) => (release = resolve));
      return { count };
    };
    const reads = Array.from({ length: 8 }, (_, client) =>
      cache.read("k", slow, { refresh: client % 2 === 0 }),
    );
    await Bun.sleep(0);
    release();
    const answers = await Promise.all(reads);
    expect(count).toBe(1);
    expect(answers.every((answer) => answer?.value.count === 1)).toBe(true);
  });

  test("a failed call answers the last stored reading as stale and calls again next time", async () => {
    const cache = open();
    const { fetch } = upstream();
    await cache.read("k", fetch);
    now += 10 * MINUTE;
    let down = 0;
    const failing = async (): Promise<{ call: number }> => {
      down++;
      throw new Error("upstream down");
    };
    expect(await cache.read("k", failing)).toEqual({ value: { call: 1 }, stale: true });
    expect(await cache.read("k", failing)).toMatchObject({ stale: true });
    expect(down).toBe(2);
    // The reading is still the old one once the upstream is back, not one a failure refreshed.
    expect(await cache.read("k", fetch)).toMatchObject({ value: { call: 2 }, stale: false });
  });

  test("a failed call with nothing stored throws", async () => {
    const cache = open();
    await expect(
      cache.read("k", async () => {
        throw new Error("upstream down");
      }),
    ).rejects.toThrow("upstream down");
    // A failure leaves no reading behind: the next read calls the upstream.
    expect(await cache.read("k", upstream().fetch)).toMatchObject({ value: { call: 1 } });
  });

  test("a null value clears the reading, and a value `keep` refuses is answered but not stored", async () => {
    const cache = open();
    const { calls, fetch } = upstream();
    await cache.read("k", fetch);
    now += 10 * MINUTE;
    expect(await cache.read("k", async () => null)).toBeNull();
    // Nothing is stored now, so a failure has nothing to fall back to.
    await expect(
      cache.read("k", async () => {
        throw new Error("down");
      }),
    ).rejects.toThrow("down");
    expect(await cache.read("k", fetch, { keep: () => false })).toMatchObject({
      value: { call: 2 },
    });
    await cache.read("k", fetch);
    expect(calls.count).toBe(3);
  });

  test("a stored time ahead of the clock is not trusted", async () => {
    const { calls, fetch } = upstream();
    const cache = open();
    await cache.read("k", fetch);
    now -= 2 * USAGE_MAX_AGE_MS;
    await cache.read("k", fetch);
    expect(calls.count).toBe(2);
  });

  test("the files of two daemons are separate", async () => {
    const stable = mkdtempSync(join(tmpdir(), "usage-cache-stable-"));
    try {
      const beta = open();
      const other = open(stable);
      const { calls, fetch } = upstream();
      await beta.read("k", fetch);
      // The other daemon's home holds its own file: it calls the upstream for itself.
      expect(await other.read("k", fetch)).toMatchObject({ value: { call: 2 } });
      expect(calls.count).toBe(2);
      expect(statSync(join(dir, "usage-cache.sqlite")).isFile()).toBe(true);
      expect(statSync(join(stable, "usage-cache.sqlite")).isFile()).toBe(true);
    } finally {
      for (const cache of caches.splice(0)) await cache.close();
      rmSync(stable, { recursive: true, force: true });
    }
  });

  test("a file that is not a database costs the stored readings, not the daemon", async () => {
    writeFileSync(
      join(dir, "usage-cache.sqlite"),
      "not a database, long enough to be a header: ".repeat(20),
    );
    const cache = open();
    expect(await cache.read("k", upstream().fetch)).toMatchObject({ value: { call: 1 } });
  });
});
