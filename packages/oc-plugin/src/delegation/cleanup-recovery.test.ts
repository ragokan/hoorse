import { expect, mock, test } from "bun:test";
import type { Context } from "@opencode/plugin/promise/plugin";
import { memoryStorage, testEdge } from "./fixture-state.js";
import type { Edge } from "./state.js";

const data = new Map<string, unknown>([["delegation/host-id", "local"]]);
const watched: string[] = [];
const hooks = new Map<string, (event: { sessionID: string }) => Promise<void>>();
const client = {
  session: { get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID, time: {} }) },
};
mock.module("./service.js", () => ({ ownService: async () => client, meetsMinimum: () => true }));
mock.module("./cleanup.js", () => ({ startCleanup: async () => {} }));
mock.module("./input.js", () => ({
  waitForInput: async () => undefined,
  watchLocalInput: async (_ctx: Context, edge: Edge) => watched.push(edge.operationID),
}));
const { createDelegation } = await import("./tools.js");
const ctx = {
  options: {},
  location: { directory: "/rearm" },
  storage: memoryStorage(data),
  session: {
    ...client.session,
    hook: async (name: string, run: (event: { sessionID: string }) => Promise<void>) => {
      hooks.set(name, run);
      return { dispose: async () => {} };
    },
  },
} as unknown as Context;

test("idle rearming skips local children whose completion is already persisted", async () => {
  const local = { parentSessionID: "parent", kind: "native" } as const;
  const done = testEdge({ ...local, operationID: "done", sessionID: "done-child" });
  const open = testEdge({ ...local, operationID: "open", sessionID: "open-child" });
  data.set("delegation/edge/done", done);
  data.set("delegation/edge/open", open);
  data.set("delegation/result/done", { status: "completed", observedAt: 1 });
  data.set("delegation/result/open", { status: "pending", observedAt: 1 });
  const delegation = await createDelegation(ctx);
  try {
    await hooks.get("experimental.idle")!({ sessionID: "parent" });
    // A follow-up resets its result to pending, which makes the completed child watchable again.
    expect(watched).toEqual(["open"]);
  } finally {
    await delegation.close();
  }
});

test("edges.list returns native edges and silently ignores retired quiet and peer records", async () => {
  const local = testEdge({ operationID: "native", sessionID: "child-native" });
  const quiet = { ...testEdge({ operationID: "quiet", sessionID: "child-quiet" }), kind: "quiet" };
  const outgoing = { ...local, operationID: "old-remote", kind: "remote" };
  const inbound = { ...quiet, operationID: "old-inbound", sessionID: "child-inbound" };
  data.clear();
  data.set("delegation/host-id", "local");
  data.set("delegation/edge/native", local);
  data.set("delegation/edge/quiet", quiet);
  data.set("delegation/edge/old-remote", outgoing);
  data.set("delegation/edge/inbound-old-inbound", inbound);
  data.set("delegation/current/parent/local/child-native", "old-remote");
  const before = structuredClone([...data]);
  const delegation = await createDelegation(ctx);
  try {
    expect(await delegation.rpc.handlers["edges.list"]({ sessionIDs: ["parent"] })).toEqual({
      edges: [local],
      currentOperationIDs: ["native"],
    });
    expect([...data]).toEqual(before);
  } finally {
    await delegation.close();
  }
});
