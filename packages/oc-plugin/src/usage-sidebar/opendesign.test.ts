import { expect, test } from "bun:test";
import {
  createOpenDesignReader,
  createOpenDesignUsage,
  fetchOpenDesignQuota,
  parseOpenDesignConfig,
  parseOpenDesignWindows,
  OpenDesignUnavailable,
} from "./opendesign";

const API = "https://amr-api.open-design.ai";
const config = (profiles: Record<string, unknown>) => JSON.stringify({ profiles });

test("the control key comes from prod, else from the first profile of the account API", () => {
  expect(
    parseOpenDesignConfig(
      config({
        dev: { controlKey: "dev-key", apiUrl: API },
        prod: { controlKey: "prod-key", apiUrl: `${API}/` },
      }),
    ).controlKey,
  ).toBe("prod-key");
  expect(
    parseOpenDesignConfig(
      config({
        prod: { controlKey: "local", apiUrl: "http://localhost:8080" },
        staging: { controlKey: "staging-key", apiUrl: API },
      }),
    ).controlKey,
  ).toBe("staging-key");
  for (const apiUrl of [
    "https://amr-api.open-design.ai.evil.example",
    "https://user@amr-api.open-design.ai",
    "https://amr-api.open-design.ai:8443",
    "http://amr-api.open-design.ai",
  ])
    expect(() => parseOpenDesignConfig(config({ prod: { controlKey: "k", apiUrl } }))).toThrow(
      OpenDesignUnavailable,
    );
  expect(() => parseOpenDesignConfig("{")).toThrow(OpenDesignUnavailable);
});

test("the coding plan's 5-hour and 7-day windows become percent used", async () => {
  const percent = (windows: unknown[]) =>
    createOpenDesignUsage({ readKey: async () => "key", fetch: account(windows).fetch }).get();
  expect(
    await percent([
      { durationSeconds: 18000, usedCredits: "3379", limitCredits: "50000" },
      { durationSeconds: 604800, usedCredits: "200000.5", limitCredits: "400000" },
      { durationSeconds: 86400, usedCredits: "1", limitCredits: "2" },
    ]),
  ).toEqual({ "5h": 6.758, "7d": 50.000125 });
  expect(await percent([{ durationSeconds: 18000, usedCredits: "x", limitCredits: "1" }])).toEqual({
    "5h": null,
    "7d": null,
  });
});

function account(windows: unknown[]) {
  const requests: string[] = [];
  let fail = false;
  const fetch = async (url: string, init: RequestInit) => {
    requests.push(`${url} ${new Headers(init.headers).get("authorization")}`);
    if (fail) return new Response("no", { status: 503 });
    if (url.endsWith("/workspaces/current"))
      return Response.json({ workspaceId: "ws 1", planId: "go" });
    return Response.json({ codingPlan: { windows } });
  };
  return { requests, fetch, failNext: () => (fail = true) };
}

test("reads the account API with the key, caches a minute, and keeps the last reading through a failure", async () => {
  let now = 0;
  let key = "key-1";
  const api = account([{ durationSeconds: 18000, usedCredits: "25", limitCredits: "100" }]);
  const usage = createOpenDesignUsage({
    readKey: async () => key,
    fetch: api.fetch,
    now: () => now,
  });
  expect(await usage.get()).toEqual({ "5h": 25, "7d": null });
  expect(api.requests).toEqual([
    `${API}/api/v1/workspaces/current Bearer key-1`,
    `${API}/api/v1/workspaces/ws%201/billing/preflight Bearer key-1`,
  ]);
  now = 59_000;
  await usage.get();
  expect(api.requests).toHaveLength(2);
  now = 61_000;
  api.failNext();
  expect(await usage.get()).toEqual({ "5h": 25, "7d": null });
  // Another account's key drops the last reading rather than showing it for the new one.
  key = "key-2";
  expect(await usage.get()).toBeNull();
});

test("a host without an OpenDesign config has no source", async () => {
  const usage = createOpenDesignUsage({
    readKey: async () => {
      throw new OpenDesignUnavailable("No readable OpenDesign config");
    },
  });
  expect(await usage.get()).toBeNull();
});

test("the card rejects a missing plan and reserves the first duplicate; the sidebar accepts the next usable window", async () => {
  const windows = [
    { durationSeconds: 18_000, usedCredits: "bad", limitCredits: 100 },
    {
      durationSeconds: 18_000,
      usedCredits: 25,
      limitCredits: 100,
      remainingCredits: 75,
      resetsAt: "2026-12-12T23:59:00Z",
    },
  ];
  expect(parseOpenDesignWindows({ codingPlan: { windows } })).toEqual([]);
  const fetch = async (url: string) =>
    url.endsWith("/current")
      ? Response.json({ workspaceId: "test" })
      : Response.json({ codingPlan: { windows } });
  expect(await createOpenDesignUsage({ readKey: async () => "key", fetch }).get()).toEqual({
    "5h": 25,
    "7d": null,
  });
  const fixture = { apiUrl: API, controlKey: "fixture" };
  await expect(fetchOpenDesignQuota(fixture, { fetch })).rejects.toThrow("no current workspace");
  expect((await fetchOpenDesignQuota(fixture, { fetch, mode: "sidebar" })).windows).toHaveLength(1);
});

test("a read from the previous key cannot replace the active account's quota", async () => {
  const pending = Promise.withResolvers<{ stale: boolean; account: string }>();
  const started = Promise.withResolvers<void>();
  let key = "one";
  const reader = createOpenDesignReader({
    readConfig: async () => ({ apiUrl: API, controlKey: key }),
    fetchQuota: async ({ controlKey }) => {
      if (controlKey !== "one") return { stale: false, account: controlKey };
      started.resolve();
      return pending.promise;
    },
    cacheMs: 10_000,
  });
  const older = reader.get();
  await started.promise;
  key = "two";
  expect(await reader.get()).toEqual({ stale: false, account: "two" });
  pending.resolve({ stale: false, account: "one" });
  expect(await older).toBeNull();
  expect(await reader.get()).toEqual({ stale: false, account: "two" });
});
