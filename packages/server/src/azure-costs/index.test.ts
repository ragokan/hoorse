import { AzureCostReport } from "@hoorse/protocol/azure-costs";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { USAGE_MAX_AGE_MS, USAGE_REFRESH_AFTER_MS, UsageCache } from "../utils/usage-cache.js";
import { AZURE_COSTS_FAILURE_MS, AzureConfigUnavailable, AzureCosts } from "./index.js";

const stats = (cost: number, host = "buildbox", dbPath = "/x/usage.db") => ({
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
    reasoning_tokens: 138910,
    image_input_tokens: 1208,
    image_output_tokens: 6144,
    total_tokens: 148890706,
    cost_usd: cost,
  },
  by_model: [{ key: "gpt-6.2-sol", requests: 919, errors: 0, cost_usd: 49.3 }],
  by_resource: [],
  by_day: [],
  recent: [],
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
      hits.push(request.method + " " + url.pathname + " " + url.searchParams.get("window"));
      return answer();
    },
  });
  origin = proxy.url.origin;
});
afterAll(() => proxy.stop(true));

// Each subject keeps its reports in a usage cache file in a temp dir; `home` names the dir and
// `start` the clock, so a second subject in the same dir is a daemon restarted.
const homes: string[] = [];
const caches: UsageCache[] = [];
afterEach(async () => {
  for (const cache of caches.splice(0)) await cache.close();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function subject({
  home = mkdtempSync(join(tmpdir(), "azure-costs-")),
  start = 1_000_000,
  ...options
}: Partial<ConstructorParameters<typeof AzureCosts>[0]> & { home?: string; start?: number } = {}) {
  let now = start;
  homes.push(home);
  const cache = new UsageCache(join(home, "usage-cache.sqlite"), () => now);
  caches.push(cache);
  const outages: string[] = [];
  const costs = new AzureCosts({
    cache,
    providerBaseURLs: async () => [`${origin}/example-eastus`],
    now: () => now,
    onOutage: (message) => outages.push(message),
    ...options,
  });
  return {
    costs,
    outages,
    home,
    close: () => cache.close(),
    advance: (ms: number) => (now += ms),
    now: () => now,
  };
}

describe("AzureCosts", () => {
  test("reads one window from /stats.json and reports the proxy's estimate", async () => {
    hits = [];
    const { costs } = subject();
    const report = await costs.get("7d");
    expect(hits).toEqual(["GET /stats.json 7d"]);
    expect(AzureCostReport.allows(report)).toBe(true);
    expect(report).toEqual({
      window: "7d",
      totals: { cost_usd: 20.5, requests: 979, errors: 17 },
      readAt: 1_000_000,
    });
  });

  test("hides the feature when the host has no Azure provider or its URL is not the proxy", async () => {
    hits = [];
    for (const baseURLs of [[], [null], ["file:///x"], [""]]) {
      const { costs } = subject({ providerBaseURLs: async () => baseURLs });
      expect(await costs.get("24h")).toBeNull();
    }
    expect(hits).toEqual([]);
  });

  test("the usage cache decides when the proxy is read, and each window is stored apart", async () => {
    const { costs, advance } = subject();
    answer = () => Response.json(stats(20.5));
    hits = [];
    await costs.get("24h");
    await costs.get("24h");
    await costs.get("7d");
    expect(hits.map((hit) => hit.split(" ").pop())).toEqual(["24h", "7d"]);
    advance(USAGE_REFRESH_AFTER_MS);
    await costs.get("24h", { refresh: true });
    expect(hits).toHaveLength(3);
    advance(USAGE_MAX_AGE_MS);
    await costs.get("24h");
    expect(hits).toHaveLength(4);
  });

  test("an outage keeps the last figure with its own read time, retries after a minute, and recovers", async () => {
    const { costs, outages, advance } = subject();
    answer = () => Response.json(stats(20.5));
    const live = await costs.get("24h");
    expect(live?.readAt).toBe(1_000_000);
    answer = () => Response.json(stats(20.5));
    advance(USAGE_MAX_AGE_MS);
    answer = () => new Response("nope", { status: 503 });
    hits = [];
    const kept = await costs.get("24h");
    expect(kept?.totals.cost_usd).toBe(20.5);
    // A kept figure keeps the time it was really read.
    expect(kept?.readAt).toBe(1_000_000);
    expect(outages).toEqual([
      `Azure usage proxy at ${origin} is unreachable (no answer: HTTP 503)`,
    ]);
    // Nothing is cached as fresh: a read a minute after the failure goes to the proxy again.
    advance(1_000);
    await costs.get("24h");
    expect(hits).toHaveLength(1);
    advance(AZURE_COSTS_FAILURE_MS);
    await costs.get("24h");
    expect(hits).toHaveLength(2);
    expect(outages).toHaveLength(1);
    answer = () => Response.json(stats(21));
    advance(AZURE_COSTS_FAILURE_MS);
    const back = await costs.get("24h");
    // The figure is stamped with the read that returned it, not with the request that served it.
    expect(back?.readAt).toBeGreaterThan(1_000_000);
    expect(back?.readAt).toBeLessThan(
      1_000_000 + USAGE_MAX_AGE_MS + 1_000 + 3 * AZURE_COSTS_FAILURE_MS + 1,
    );
    expect(back?.totals.cost_usd).toBe(21);
    advance(1000);
    expect((await costs.get("24h"))?.readAt).toBe(back?.readAt);
  });

  test("shows nothing when the proxy was never reached", async () => {
    answer = () => new Response("down", { status: 500 });
    const { costs, outages } = subject();
    expect(await costs.get("24h")).toBeNull();
    expect(outages).toHaveLength(1);
    expect(outages[0]).toContain(`${origin}`);
  });

  test("a stored report is dropped once the host no longer has a proxy", async () => {
    answer = () => Response.json(stats(20.5));
    let providers = [`${origin}/example-eastus`];
    const { costs, advance } = subject({ providerBaseURLs: async () => providers });
    expect(await costs.get("24h")).not.toBeNull();
    providers = [];
    advance(USAGE_MAX_AGE_MS);
    expect(await costs.get("24h")).toBeNull();
    // The provider list is reused for five minutes, so a proxy that comes back is found after that.
    providers = [`${origin}/example-eastus`];
    advance(USAGE_MAX_AGE_MS);
    hits = [];
    expect((await costs.get("24h"))?.readAt).toBeGreaterThan(1_000_000);
    expect(hits).toHaveLength(1);
  });

  test("a failed config read is not remembered as no-proxy: it throws while nothing is known", async () => {
    const { costs } = subject({
      providerBaseURLs: async () => {
        throw new Error("OpenCode down");
      },
    });
    await expect(costs.get("24h")).rejects.toBeInstanceOf(AzureConfigUnavailable);
    // OpenCode answers on the next read, and the proxy is read.
    answer = () => Response.json(stats(2));
    const { costs: later } = subject({ providerBaseURLs: async () => [`${origin}/r`] });
    expect((await later.get("24h"))?.totals.cost_usd).toBe(2);
  });
});
