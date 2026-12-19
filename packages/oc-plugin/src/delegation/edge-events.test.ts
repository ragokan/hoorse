import { beforeEach, expect, mock, test } from "bun:test";
import type { Context } from "@opencode/plugin/promise/plugin";
import { Location } from "@opencode/plugin";
import { Schema } from "effect";
import { memoryContext } from "../runtime/fixtures/storage.js";
import { createObservation, runtime } from "./runtime.js";
import { testEdge } from "./fixture-state.js";

const nativeReads: string[] = [];
const notices: unknown[] = [];
let catalogFailure = false;
let formFailure = false;
let active: Record<string, unknown> = {};
await mock.module("./service.js", () => ({
  ownService: async () => ({
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        nativeReads.push(`get:${sessionID}`);
        return { id: sessionID, time: {} };
      },
      list: async ({ parentID, archived }: { parentID: string; archived: boolean }) => {
        nativeReads.push(`list:${parentID}:${archived}`);
        if (catalogFailure) throw new Error("Injected native catalog failure");
        return {
          data:
            parentID === "parent" && !archived
              ? [{ id: "native-descendant", parentID, time: {} }]
              : [],
          cursor: {},
        };
      },
      synthetic: async (input: unknown) => notices.push(input),
      active: async () => active,
      inbox: { list: async () => [] },
      context: async () => [],
      form: {
        list: async ({ sessionID }: { sessionID: string }) => {
          if (formFailure && sessionID === "native-descendant")
            throw new Error("Injected native form read failure");
          return [];
        },
      },
    },
    permission: { list: async () => [] },
  }),
  meetsMinimum: () => true,
}));
const { createDelegationChanges, publishDelegationChange } = await import("./changes.js");
const { observeAttention } = await import("./attention.js");

beforeEach(() => {
  nativeReads.length = 0;
  notices.length = 0;
  catalogFailure = false;
  formFailure = false;
  active = {};
  runtime.watchers.clear();
});

test("a surviving native registration relays a process-owned watcher after its Location closes", async () => {
  const { ctx, edge } = fixture();
  const old = register(ctx);
  const other = register({
    ...ctx,
    location: new Location.Info({
      project: ctx.location.project,
      directory: Location.Ref.fields.directory.make(`${ctx.location.directory}/other`),
    }),
  });
  try {
    old.changes.close();
    await publishDelegationChange(ctx, edge.parentSessionID);
    expect(other.emitted).toEqual([
      { name: "delegation.changed", data: { sessionID: edge.parentSessionID } },
    ]);
    expect(notices).toEqual([]);
  } finally {
    old.changes.close();
    other.changes.close();
  }
});

function fixture() {
  const data = new Map<string, unknown>();
  const directory = `/fixture/${crypto.randomUUID()}`;
  const location = Schema.decodeUnknownSync(Location.Info)({
    directory,
    project: { id: "fixture", directory, canonical: directory },
  });
  const ctx: Context = { ...memoryContext(data), location, options: {} };
  const edge = testEdge({
    parentSessionID: "native-descendant",
    sessionID: "local-child",
    logicalDepth: 2,
  });
  data.set("delegation/host-id", "source");
  data.set(`delegation/edge/${edge.operationID}`, edge);
  return { ctx, edge };
}

function register(ctx: Context) {
  const changes = createDelegationChanges(ctx);
  const emitted: { name: string; data: unknown }[] = [];
  changes.onRegistered({
    dispose: async () => {},
    events: {
      emit: async (name: string, data: unknown) => {
        emitted.push({ name, data });
      },
    },
  });
  return { changes, emitted };
}

test("attention adds the already bounded native subtree IDs without changing form metadata", async () => {
  const { ctx } = fixture();
  const result = await observeAttention(
    ctx,
    await (await import("./service.js")).ownService(),
    "parent",
    new AbortController().signal,
  );
  expect(result).toMatchObject({
    nativeSessionIDs: ["parent", "native-descendant"],
    pendingInput: [],
    attentionComplete: true,
  });
});

test("an incomplete native catalog omits subtree metadata instead of proving an empty tree", async () => {
  const { ctx } = fixture();
  catalogFailure = true;
  const result = await observeAttention(
    ctx,
    await (await import("./service.js")).ownService(),
    "parent",
    new AbortController().signal,
  );
  expect(result.attentionComplete).toBe(false);
  expect("nativeSessionIDs" in result).toBe(false);
  const observation = createObservation("parent");
  observation.publish(result);
  expect(observation.nativeTreeKnown).toBe(false);
});

test("failed form reads retain the complete native catalog IDs already read", async () => {
  const { ctx } = fixture();
  formFailure = true;
  const result = await observeAttention(
    ctx,
    await (await import("./service.js")).ownService(),
    "parent",
    new AbortController().signal,
  );
  expect(result.attentionComplete).toBe(false);
  expect(result.nativeSessionIDs).toEqual(["parent", "native-descendant"]);
  const observation = createObservation("parent");
  observation.publish(result);
  expect(observation.nativeTreeKnown).toBe(true);
  expect(observation.sessionIDs.has("native-descendant")).toBe(true);
});
