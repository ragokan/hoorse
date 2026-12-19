import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpenKodoUsage, parseOpenKodoUsage } from "./openkodo";

// The reply's shape as OpenKodo answered on 2026-12-19, trimmed to the fields that matter here.
const REPLY = {
  api_version: 1,
  plan: "Lite",
  plan_used_pct: 4.97,
  window_5h_used_pct: 0.03,
  resets_5h_at: "2026-12-19T13:06:36Z",
  window_7d_used_pct: 27.69,
  resets_7d_at: "2026-12-23T15:06:36Z",
  model_windows: [{ model: "deepseek-v4.1-flash-1214", used: 23, limit: 4347 }],
};
const QUOTA = {
  rolling: { percent: 0.03, limited: false, resetsAt: Date.parse("2026-12-19T13:06:36Z") },
  weekly: { percent: 27.69, limited: false, resetsAt: Date.parse("2026-12-23T15:06:36Z") },
};

const dir = await mkdtemp(join(tmpdir(), "openkodo-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

test("the reply's 5-hour and weekly windows become OpenCode meters", () => {
  expect(parseOpenKodoUsage(REPLY)).toEqual(QUOTA);
  expect(parseOpenKodoUsage({ ...REPLY, window_7d_used_pct: 100 }).weekly.limited).toBe(true);
  expect(() => parseOpenKodoUsage({ ...REPLY, resets_5h_at: null })).toThrow(/no 5h window/);
});

test("a host without a key has no OpenKodo source and sends nothing", async () => {
  let calls = 0;
  const usage = createOpenKodoUsage({
    keyPath: join(dir, "missing"),
    fetch: async () => {
      calls++;
      return Response.json(REPLY);
    },
  });
  expect(await usage.get()).toBeNull();
  expect(calls).toBe(0);
});

test("the key goes to the usage API alone, once a minute, and a failed read keeps the last quota", async () => {
  const keyPath = join(dir, "openkodo-key");
  await writeFile(keyPath, "sk-test\n");
  let time = 1_000_000;
  const seen: { url: string; init: RequestInit }[] = [];
  let reply: () => Response = () => Response.json(REPLY);
  const usage = createOpenKodoUsage({
    keyPath,
    now: () => time,
    fetch: async (url, init) => {
      seen.push({ url, init });
      return reply();
    },
  });
  expect(await usage.get()).toEqual(QUOTA);
  expect(await usage.get()).toEqual(QUOTA);
  expect(seen).toHaveLength(1);
  expect(seen[0]?.url).toBe("https://api.openkodo.ai/api/plugin/usage");
  expect(seen[0]?.init).toMatchObject({
    method: "GET",
    headers: { Authorization: "Bearer sk-test" },
    redirect: "error",
  });
  time += 60_000;
  reply = () => new Response("", { status: 503 });
  expect(await usage.get()).toEqual(QUOTA);
  expect(seen).toHaveLength(2);
});

test("a first read that fails answers null", async () => {
  const keyPath = join(dir, "openkodo-key-2");
  await writeFile(keyPath, "sk-test");
  const usage = createOpenKodoUsage({
    keyPath,
    fetch: async () => new Response("", { status: 401 }),
  });
  expect(await usage.get()).toBeNull();
});
