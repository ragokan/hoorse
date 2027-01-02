import { expect, mock, test } from "bun:test";
import type { Context } from "@opencode/plugin/promise/plugin";
import { memoryContext } from "../runtime/fixtures/storage.js";
import { Location } from "@opencode/plugin";
import type { SessionHooks } from "@opencode/plugin/promise/session";
import { OpenCode } from "@opencode/client";
import { Brand, Schema } from "effect";
import { testEdge } from "./fixture-state.js";
import type { Edge } from "./state.js";
import { closing } from "../../test-utils/closing";

const data = new Map<string, unknown>([["delegation/host-id", "local"]]);
const watched: string[] = [];
const hooks = new Map<string, () => Promise<void> | void>();
const events: Partial<SessionHooks> = {
  "experimental.idle": {
    sessionID: Brand.nominal<SessionHooks["experimental.idle"]["sessionID"]>()("parent"),
    background: [],
  },
};
const directory = "/rearm";
const client = {
  session: {
    get: async ({ sessionID }: { sessionID: string }) => ({
      id: sessionID,
      projectID: "fixture",
      location: { directory },
      time: { created: 1, updated: 1 },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }),
  },
};
await mock.module("./service.js", () => ({
  ownService: async () => client,
  meetsMinimum: () => true,
}));
await mock.module("./input.js", () => ({
  waitForInput: async () => undefined,
  watchLocalInput: async (_ctx: Context, edge: Edge) => watched.push(edge.operationID),
}));
const { createDelegation } = await import("./tools.js");
const { currentEdges, edges } = await import("./state.js");
const sdk = OpenCode.make({ baseUrl: "http://127.0.0.1:1" });
const ctx: Context = {
  ...memoryContext(data),
  options: {},
  location: Schema.decodeUnknownSync(Location.Info)({
    directory,
    project: { id: "fixture", directory, canonical: directory },
  }),
  session: {
    ...sdk.session,
    ...sdk.experimental.session,
    get: client.session.get,
    hook: async (name, run) => {
      hooks.set(name, () => {
        const event = events[name];
        if (!event) throw new Error(`Missing event for ${name}`);
        return run(event);
      });
      return { dispose: async () => {} };
    },
  },
};

test("idle rearming skips local children whose completion is already persisted", async () => {
  const local = { parentSessionID: "parent", kind: "native" } as const;
  const done = testEdge({ ...local, operationID: "done", sessionID: "done-child" });
  const open = testEdge({ ...local, operationID: "open", sessionID: "open-child" });
  data.set("delegation/edge/done", done);
  data.set("delegation/edge/open", open);
  data.set("delegation/current/parent/local/done-child", "done");
  data.set("delegation/current/parent/local/open-child", "open");
  data.set("delegation/result/done", { status: "completed", observedAt: 1 });
  data.set("delegation/result/open", { status: "pending", observedAt: 1 });
  await using _delegation = closing(await createDelegation(ctx));
  await hooks.get("experimental.idle")!();
  // A follow-up resets its result to pending, which makes the completed child watchable again.
  expect(watched).toEqual(["open"]);
});

test("edges and currentEdges return native edges and silently ignore retired quiet and peer records", async () => {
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
  expect(await edges(ctx)).toEqual([local]);
  expect(await currentEdges(ctx)).toEqual([local]);
  expect([...data]).toEqual(before);
});
