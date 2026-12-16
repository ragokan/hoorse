import { expect, test } from "bun:test";
import type { Context } from "@opencode/plugin/promise/plugin";
import { scanEntries } from "./storage-scan.js";

function storage(count: number) {
  const calls: { prefix: string; after?: string; limit?: number }[] = [];
  const keys = Array.from({ length: count }, (_, index) => `p/${String(index).padStart(4, "0")}`);
  const ctx = {
    storage: {
      scan: async (input: { prefix: string; after?: string; limit?: number }) => {
        calls.push(input);
        const entries = keys
          .filter((key) => key.startsWith(input.prefix) && (!input.after || key > input.after))
          .map((key) => ({ key, value: key }));
        const page = entries.slice(0, input.limit);
        return {
          entries: page,
          next: entries.length > page.length ? page.at(-1)!.key : undefined,
        };
      },
    },
  } as unknown as Context;
  return { ctx, calls, keys };
}

async function collect(entries: AsyncIterable<{ key: string }>) {
  const keys: string[] = [];
  for await (const entry of entries) keys.push(entry.key);
  return keys;
}

test("every entry under the prefix is read in key order, 100 to a page", async () => {
  const { ctx, calls, keys } = storage(250);
  expect(await collect(scanEntries(ctx, "p/"))).toEqual(keys);
  expect(calls).toEqual([
    { prefix: "p/", after: undefined, limit: 100 },
    { prefix: "p/", after: "p/0099", limit: 100 },
    { prefix: "p/", after: "p/0199", limit: 100 },
  ]);
});

test("a caller that stops early reads no further page", async () => {
  const { ctx, calls } = storage(250);
  for await (const entry of scanEntries(ctx, "p/")) if (entry.key === "p/0150") break;
  expect(calls).toHaveLength(2);
});

test("the page size is the caller's when it asks for one", async () => {
  const { ctx, calls } = storage(5);
  expect(await collect(scanEntries(ctx, "p/", { limit: 2 }))).toHaveLength(5);
  expect(calls.map((call) => call.limit)).toEqual([2, 2, 2]);
});

test("an aborted signal stops the scan before the next page is requested", async () => {
  const { ctx, calls } = storage(250);
  const abort = new AbortController();
  const seen: string[] = [];
  await expect(
    (async () => {
      for await (const entry of scanEntries(ctx, "p/", { signal: abort.signal })) {
        seen.push(entry.key);
        if (seen.length === 100) abort.abort(new Error("stop"));
      }
    })(),
  ).rejects.toThrow("stop");
  expect(seen).toHaveLength(100);
  expect(calls).toHaveLength(1);
});
