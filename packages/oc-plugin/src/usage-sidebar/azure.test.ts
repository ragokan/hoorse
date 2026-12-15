import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  AzureConfigUnavailable,
  combine,
  createAzureCosts,
  proxyOrigin,
  proxyStats,
  type AzureCostsOptions,
} from "./azure";

// Hoorse's daemon settings: under the app's 30-minute re-read, a one-minute rest after a failure,
// a 30-second floor for refresh and a five-minute provider list.
const CACHE_MS = 28 * 60_000;
const FAILURE_MS = 60_000;
const REFRESH_FLOOR_MS = 30_000;
const daemon = { cacheMs: CACHE_MS, refreshFloorMs: REFRESH_FLOOR_MS, configTtlMs: 5 * 60_000 };

const stats = (cost: number, host = "pool-host", dbPath = "/x/usage.db") => ({
  host,
  db_path: dbPath,
  window: "24h",
  totals: {
    key: "total",
    requests: 979,
    errors: 17,
    input_tokens: 148435723,
    cached_input_tokens: 145823186,
    output_tokens: 454932,
    total_tokens: 148890706,
    cost_usd: cost,
  },
  by_model: [{ key: "gpt-6.2-sol", requests: 919, errors: 0, cost_usd: 49.3 }],
});

let proxy: ReturnType<typeof Bun.serve>;
let origin: string;
let hits: string[] = [];
let answer: () => Response = () => Response.json(stats(20.5));
beforeAll(() => {
  proxy = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      hits.push(`${request.method} ${url.pathname} ${url.searchParams.get("window")}`);
      return answer();
    },
  });
  origin = proxy.url.origin;
});
afterAll(() => proxy.stop(true));

function subject(options: Partial<AzureCostsOptions> = {}) {
  let now = 1_000_000;
  const outages: string[] = [];
  const costs = createAzureCosts<"24h" | "7d" | "30d">({
    ...daemon,
    baseURLs: async () => [`${origin}/example-eastus`],
    now: () => now,
    onOutage: (message) => outages.push(message),
    ...options,
  });
  return { costs, outages, advance: (ms: number) => (now += ms) };
}

describe("proxyOrigin and proxyStats", () => {
  test("take the origin of an http(s) base URL and nothing else", () => {
    expect(proxyOrigin("http://100.64.0.10:7475/example-eastus")).toBe(
      "http://100.64.0.10:7475",
    );
    expect(proxyOrigin("https://proxy.example:8443/a/b?x=1")).toBe("https://proxy.example:8443");
    for (const none of [null, undefined, "", "not a url", "file:///etc/passwd"])
      expect(proxyOrigin(none)).toBeNull();
  });

  test("check the proxy's identity and figures", () => {
    expect(proxyStats(stats(1))).toEqual({
      host: "pool-host",
      db_path: "/x/usage.db",
      totals: { requests: 979, errors: 17, cost_usd: 1 },
    });
    for (const bad of [
      { host: "x", totals: { cost_usd: "1" } },
      stats(-1),
      stats(Number.NaN),
      { ...stats(1), totals: { ...stats(1).totals, requests: -1 } },
      { ...stats(1), host: "h".repeat(257) },
      null,
    ])
      expect(proxyStats(bad)).toBeNull();
  });
});

describe("combine", () => {
  const report = (cost: number, readAt: number) => ({
    window: "24h",
    totals: { requests: 1, errors: 0, cost_usd: cost },
    readAt,
  });

  test("sums distinct proxies and keeps the oldest figure's read time", () => {
    expect(
      combine("24h", [
        { report: report(1.5, 10), live: true },
        { report: report(2.25, 4), live: true },
      ]),
    ).toEqual({ window: "24h", totals: { cost_usd: 3.75, requests: 2, errors: 0 }, readAt: 4 });
    expect(combine("24h", [{ report: report(1, 3), live: false }])).toMatchObject({
      totals: { cost_usd: 1 },
      readAt: 3,
    });
    expect(combine("24h", [])).toBeNull();
  });
});

describe("createAzureCosts", () => {
  test("reads one window from /stats.json and reports the proxy's estimate", async () => {
    hits = [];
    expect(await subject().costs.get("7d")).toEqual({
      window: "7d",
      totals: { cost_usd: 20.5, requests: 979, errors: 17 },
      readAt: 1_000_000,
    });
    expect(hits).toEqual(["GET /stats.json 7d"]);
  });

  test("answers null when no provider's URL is the proxy", async () => {
    hits = [];
    for (const baseURLs of [[], [null], ["file:///x"], [""], [undefined, "not a url"]])
      expect(await subject({ baseURLs: async () => baseURLs }).costs.get("24h")).toBeNull();
    expect(hits).toEqual([]);
  });

  test("reuses a report under the cache age, then reads again", async () => {
    const { costs, advance } = subject();
    hits = [];
    await costs.get("24h");
    await costs.get("24h");
    advance(CACHE_MS - 1);
    await costs.get("24h");
    expect(hits).toHaveLength(1);
    advance(1);
    await costs.get("24h");
    expect(hits).toHaveLength(2);
  });

  test("a 30-minute re-read always meets an expired cache, even after a slow first read", async () => {
    const { costs, advance } = subject({
      baseURLs: async () => {
        await Bun.sleep(0);
        return [`${origin}/example-eastus`];
      },
    });
    await costs.get("24h");
    advance(30 * 60_000);
    hits = [];
    await costs.get("24h");
    expect(hits).toHaveLength(1);
  });

  test("refresh bypasses the cache past its floor, and windows are cached apart", async () => {
    const { costs, advance } = subject();
    hits = [];
    await costs.get("24h");
    for (let tap = 0; tap < 5; tap++) await costs.get("24h", { refresh: true });
    expect(hits).toHaveLength(1);
    advance(REFRESH_FLOOR_MS);
    await costs.get("24h", { refresh: true });
    await costs.get("7d");
    expect(hits.map((hit) => hit.split(" ").pop())).toEqual(["24h", "24h", "7d"]);
  });

  test("shares one read between callers that arrive together", async () => {
    const { costs } = subject();
    hits = [];
    await Promise.all([costs.get("30d"), costs.get("30d"), costs.get("30d")]);
    expect(hits).toHaveLength(1);
  });

  test("an outage keeps the last figure with its own read time, rests, and recovers", async () => {
    const { costs, outages, advance } = subject();
    answer = () => Response.json(stats(20.5));
    expect((await costs.get("24h"))?.readAt).toBe(1_000_000);
    advance(CACHE_MS);
    answer = () => new Response("nope", { status: 503 });
    hits = [];
    const kept = await costs.get("24h");
    expect(kept?.totals.cost_usd).toBe(20.5);
    expect(kept?.readAt).toBe(1_000_000);
    expect(outages).toEqual([
      `Azure usage proxy at ${origin} is unreachable (no answer: HTTP 503)`,
    ]);
    // Nothing is cached as fresh: a read after the rest goes to the proxy again.
    advance(1_000);
    await costs.get("24h");
    expect(hits).toHaveLength(1);
    advance(FAILURE_MS);
    await costs.get("24h");
    expect(hits).toHaveLength(2);
    expect(outages).toHaveLength(1);
    answer = () => Response.json(stats(21));
    advance(FAILURE_MS);
    const back = await costs.get("24h");
    expect(back?.totals.cost_usd).toBe(21);
    expect(back?.readAt).toBe(1_000_000 + CACHE_MS + 1_000 + 2 * FAILURE_MS);
    advance(1000);
    expect((await costs.get("24h"))?.readAt).toBe(back?.readAt);
  });

  test("a proxy never reached, too large or malformed is an outage, without quoting the body", async () => {
    answer = () => new Response("down", { status: 500 });
    const down = subject();
    expect(await down.costs.get("24h")).toBeNull();
    expect(down.outages).toEqual([
      `Azure usage proxy at ${origin} is unreachable (no answer: HTTP 500)`,
    ]);
    // A declared length over the limit fails before any body is read.
    const large = subject({
      fetch: async () =>
        new Response(JSON.stringify(stats(20.5)), {
          headers: { "content-length": String(2 * 1024 * 1024) },
        }),
    });
    expect(await large.costs.get("24h")).toBeNull();
    expect(large.outages).toEqual([
      `Azure usage proxy at ${origin} is unreachable (no answer: Response too large)`,
    ]);
    answer = () => new Response("<html>secret</html>", { status: 200 });
    const html = subject();
    expect(await html.costs.get("24h")).toBeNull();
    expect(html.outages).toEqual([
      `Azure usage proxy at ${origin} is unreachable (no answer: malformed JSON)`,
    ]);
    answer = () => Response.json({ host: "x", totals: { cost_usd: 1 } });
    const partial = subject();
    expect(await partial.costs.get("24h")).toBeNull();
    expect(partial.outages).toEqual([
      `Azure usage proxy at ${origin} is unreachable (malformed stats.json)`,
    ]);
  });

  test("a failed provider read throws while nothing is known, and keeps origins found before", async () => {
    const failing = subject({
      baseURLs: async () => {
        throw new Error("OpenCode down");
      },
    });
    await expect(failing.costs.get("24h")).rejects.toBeInstanceOf(AzureConfigUnavailable);
    let reads = 0;
    answer = () => Response.json(stats(20.5));
    const { costs, advance } = subject({
      baseURLs: async () => {
        if (++reads > 1) throw new Error("OpenCode down");
        return [`${origin}/example-eastus`];
      },
    });
    expect((await costs.get("24h"))?.totals.cost_usd).toBe(20.5);
    advance(CACHE_MS + 1);
    answer = () => Response.json(stats(22));
    expect((await costs.get("24h"))?.totals.cost_usd).toBe(22);
    expect(reads).toBe(2);
  });

  test("distinct proxies are summed once each, whatever the number of origins reaching them", async () => {
    const replies: Record<string, () => Response> = {
      "http://a:7475": () => Response.json(stats(0.14, "devbox")),
      "http://b:7475": () => Response.json(stats(0.14, "devbox")),
      "http://c:7475": () => Response.json(stats(2, "other")),
    };
    const asked: string[] = [];
    const { costs } = subject({
      baseURLs: async () => ["http://a:7475/eastus", "http://b:7475/eastus2", "http://c:7475/x"],
      fetch: async (url) => {
        asked.push(url.origin);
        return replies[url.origin]!();
      },
    });
    expect((await costs.get("24h"))?.totals.cost_usd).toBeCloseTo(2.14);
    expect(asked).toEqual(["http://a:7475", "http://b:7475", "http://c:7475"]);
    // Once b is known to reach a's proxy, a round that has read a skips it.
    await costs.get("7d");
    expect(asked.slice(3)).toEqual(["http://a:7475", "http://c:7475"]);
  });

  test("never calls anything but GET /stats.json, and gives up on a stalled proxy", async () => {
    const methods: string[] = [];
    const stalled = Bun.serve({
      port: 0,
      fetch(request) {
        methods.push(`${request.method} ${new URL(request.url).pathname}`);
        return new Promise<Response>(() => {});
      },
    });
    try {
      const { costs, outages } = subject({ baseURLs: async () => [stalled.url.origin] });
      const started = Date.now();
      expect(await costs.get("24h", { refresh: true })).toBeNull();
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(methods).toEqual(["GET /stats.json"]);
      expect(outages).toHaveLength(1);
    } finally {
      stalled.stop(true);
    }
  }, 15_000);
});

test("the sidebar keeps accepting cost-only proxies and reads the provider list when its figure expires", async () => {
  let at = 0;
  let discovered = 0;
  const reader = createAzureCosts({
    sidebar: true,
    cacheMs: 300_000,
    now: () => at,
    baseURLs: async () => {
      if (++discovered > 1) throw new Error("provider catalog unavailable");
      return ["http://proxy.test/resource"];
    },
    fetch: async () => Response.json({ host: "test", db_path: "/test", totals: { cost_usd: 1.5 } }),
  });
  expect((await reader.get("24h"))?.totals.cost_usd).toBe(1.5);
  at = 299_999;
  expect((await reader.get("24h"))?.totals.cost_usd).toBe(1.5);
  expect(discovered).toBe(1);
  at = 300_000;
  await expect(reader.get("24h")).rejects.toThrow("provider catalog unavailable");
});
