import { expect, mock, test } from "bun:test";
import type { SessionListInput } from "@opencode/client";
import { memoryContext } from "../runtime/fixtures/storage.js";
import { makeClient, type OwnServiceClient } from "../runtime/own-service.js";
import { observationKey } from "./state.js";
import { testEdge } from "./fixture-state.js";

// The native catalog is empty: every recorded child is long gone, so the pass has nothing to
// archive and reads only what it must to know that.
const native: string[] = [];
const base = makeClient({ url: "http://127.0.0.1:1" });
const client: OwnServiceClient = {
  ...base,
  session: {
    ...base.session,
    list: async (input: SessionListInput = {}) => {
      native.push(`list:${input.archived}`);
      return { data: [], cursor: { next: null } };
    },
    active: async () => {
      native.push("active");
      return {};
    },
  },
  experimental: { ...base.experimental, job: { ...base.experimental.job, list: async () => [] } },
};
await mock.module("./service.js", () => ({ ownService: async () => client }));
const { sweep } = await import("./cleanup.js");

function history(data: Map<string, unknown>, operations: number) {
  for (let index = 0; index < operations; index++) {
    const edge = testEdge({
      sessionID: `child-${index}`,
      operationID: `op-${String(index).padStart(5, "0")}`,
      kind: "native",
      createdAt: index + 1,
    });
    data.set(`delegation/edge/${edge.operationID}`, edge);
    data.set(observationKey(edge, "host"), edge.operationID);
  }
}

test("an idle cleanup pass reads the whole edge history once, and nothing else grows with it", async () => {
  const data = new Map<string, unknown>();
  history(data, 250);
  const scans = new Map<string, { calls: number; entries: number }>();
  const baseContext = memoryContext(data);
  const { storage } = baseContext;
  const ctx = {
    ...baseContext,
    options: { autoArchiveAfterMs: 1 },
    storage: {
      ...storage,
      scan: async (options: { prefix: string }) => {
        const page = await storage.scan(options);
        const seen = scans.get(options.prefix) ?? { calls: 0, entries: 0 };
        scans.set(options.prefix, {
          calls: seen.calls + 1,
          entries: seen.entries + page.entries.length,
        });
        return page;
      },
    },
  };
  await sweep(ctx, 1, new AbortController().signal);
  const measured = Object.fromEntries(scans);
  // One full read of the history: 250 entries in three pages.
  expect(measured["delegation/edge/"]).toEqual({ calls: 3, entries: 250 });
  expect(native).toEqual(["list:false", "list:true", "active", "active"]);
  expect(Object.keys(measured).toSorted()).toEqual(["delegation/edge/"]);
});
