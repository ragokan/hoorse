import { OpenCode } from "@opencode/client";
import { memoryContext } from "../runtime/fixtures/storage.js";
import { expect, test } from "bun:test";
import type { Context } from "@opencode/plugin/promise/plugin";
import { Location } from "@opencode/plugin";
import { Brand, Schema } from "effect";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import {
  currentEdgeFor,
  currentEdges,
  edges,
  isCurrentEdge,
  observationKey,
  recordEdge,
  type Edge,
} from "./state.js";
import { memoryStorage, testEdge } from "./fixture-state.js";

/**
 * Edge history grows with every delegation call and is never deleted: the records are the
 * authorization and policy history, so they cannot be retired. These tests pin what reading it
 * costs. A storage `scan` page holds 100 entries and a `get` is one request, so both are counted.
 */

interface Counts {
  scans: number;
  entries: number;
  gets: number;
  prefixes: Map<string, number>;
}

function countedStorage(data: Map<string, unknown>) {
  const counts: Counts = { scans: 0, entries: 0, gets: 0, prefixes: new Map() };
  const backing = memoryStorage(data);
  const storage: Context["storage"] = {
    ...backing,
    get: async (key) => {
      counts.gets++;
      return backing.get(key);
    },
    scan: async (options) => {
      const { prefix } = options;
      counts.scans++;
      counts.prefixes.set(prefix, (counts.prefixes.get(prefix) ?? 0) + 1);
      const page = await backing.scan(options);
      counts.entries += page.entries.length;
      return page;
    },
  };
  return { storage, counts };
}

function record(operationID: string, overrides: Partial<Edge> = {}): Edge {
  return testEdge({
    messageID: `message-${operationID}`,
    callID: `call-${operationID}`,
    operationID,
    inputID: `input-${operationID}`,
    kind: "native",
    ...overrides,
  });
}

/** Write an edge the way a launch does: the record and the pointer to the key's current edge. */
function put(data: Map<string, unknown>, edge: Edge, pointer = true) {
  data.set(`delegation/edge/${edge.operationID}`, edge);
  if (pointer) data.set(observationKey(edge, "host"), edge.operationID);
}

/** `operations` launches spread over `children` children, each child's last launch current. */
function history(data: Map<string, unknown>, operations: number, children: number) {
  for (let index = 0; index < operations; index++)
    put(
      data,
      record(`op-${String(index).padStart(5, "0")}`, {
        sessionID: `child-${String(index % children).padStart(4, "0")}`,
        createdAt: index + 1,
      }),
    );
}

function contextOf(storage: ReturnType<typeof countedStorage>["storage"]) {
  const sdk = OpenCode.make({ baseUrl: "http://sessions.invalid" });
  const directory = "/nowhere";
  const location = Schema.decodeUnknownSync(Location.Info)({
    directory,
    project: { id: "fixture", directory, canonical: directory },
  });
  const ctx: Context = {
    ...memoryContext(),
    storage,
    location,
    session: {
      ...sdk.session,
      wait: sdk.experimental.session.wait,
      instructions: sdk.experimental.session.instructions,
      hook: async () => {
        throw new Error("Unexpected session hook");
      },
      get: async ({ sessionID }) => ({
        id: sessionID,
        projectID: "project",
        location: { directory: "/fixture" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 0, updated: 0 },
      }),
    },
  };
  return ctx;
}

test("current edges read the pointer table in pages instead of one request per child", async () => {
  const data = new Map<string, unknown>([["delegation/host-id", "host"]]);
  history(data, 250, 120);
  const { storage, counts } = countedStorage(data);
  const current = await currentEdges(contextOf(storage));
  expect(current).toHaveLength(120);
  expect(new Set(current.map((edge) => edge.operationID)).size).toBe(120);
  expect(counts.gets).toBe(1);
  expect(Object.fromEntries(counts.prefixes)).toEqual({
    "delegation/edge/": 3,
    "delegation/current/": 2,
  });
  expect(counts.entries).toBe(250 + 120);
});

test("an edge's currentness is read from its pointer: three requests, no history scan", async () => {
  const data = new Map<string, unknown>([["delegation/host-id", "host"]]);
  history(data, 250, 120);
  const { storage, counts } = countedStorage(data);
  const ctx = contextOf(storage);
  const latest = record("op-00249", { sessionID: "child-0009", createdAt: 250 });
  expect(await isCurrentEdge(ctx, latest)).toBe(true);
  expect(await isCurrentEdge(ctx, record("op-00009", { sessionID: "child-0009" }))).toBe(false);
  expect(counts.scans).toBe(0);
  expect(counts.gets).toBe(6);
});

test("a continuation inherits its group from the key's current edge without reading history", async () => {
  const data = new Map<string, unknown>([["delegation/host-id", "host"]]);
  history(data, 250, 120);
  const previous = record("op-previous", {
    sessionID: "child-0003",
    createdAt: 1_000,
    group: "reviewers",
  });
  put(data, previous);
  const { storage, counts } = countedStorage(data);
  const context = {
    tool: {
      call: () => {
        throw new Error("Unexpected nested tool call");
      },
    },
    sessionID: Brand.nominal<ToolContext["sessionID"]>()("parent"),
    messageID: Brand.nominal<ToolContext["messageID"]>()("message-next"),
    id: Brand.nominal<ToolContext["id"]>()("call-next"),
    signal: new AbortController().signal,
    agent: Brand.nominal<ToolContext["agent"]>()("worker"),
    progress: async () => {},
  } satisfies ToolContext;
  const created = await recordEdge(contextOf(storage), context, "child-0003", {});
  expect(created.group).toBe("reviewers");
  expect(data.get(observationKey(created, "host"))).toBe(created.operationID);
  expect(counts.scans).toBe(0);
});

/** The fast read must give the answer the full computation gives, for edges read from storage. */
const stores: [string, (data: Map<string, unknown>) => void][] = [
  [
    "the pointer names an older edge than the newest by time",
    (data) => {
      put(data, record("a", { createdAt: 5 }), false);
      put(data, record("b", { createdAt: 2 }));
    },
  ],
  [
    "no pointer: the latest edge by time wins, the later key on a tie",
    (data) => {
      put(data, record("a", { createdAt: 3 }), false);
      put(data, record("b", { createdAt: 3 }), false);
      put(data, record("c", { createdAt: 1 }), false);
    },
  ],
  [
    "the pointer names an operation with no record",
    (data) => {
      put(data, record("a", { createdAt: 1 }), false);
      put(data, record("b", { createdAt: 2 }), false);
      data.set(observationKey(record("a"), "host"), "gone");
    },
  ],
  [
    "the pointer names another child's edge",
    (data) => {
      put(data, record("a", { createdAt: 1 }), false);
      put(data, record("b", { sessionID: "other", createdAt: 2 }));
      data.set(observationKey(record("a"), "host"), "b");
    },
  ],
  [
    "the pointer is not a string",
    (data) => {
      put(data, record("a", { createdAt: 1 }), false);
      put(data, record("b", { createdAt: 2 }), false);
      data.set(observationKey(record("a"), "host"), { operationID: "a" });
    },
  ],
  [
    "a record stored under another operation's key",
    (data) => {
      data.set("delegation/edge/misfiled", record("a", { createdAt: 1 }));
      put(data, record("b", { createdAt: 2 }), false);
      data.set(observationKey(record("a"), "host"), "a");
    },
  ],
  [
    "an unreadable record is no edge",
    (data) => {
      put(data, record("a", { createdAt: 1 }), false);
      data.set("delegation/edge/b", { version: 1, operationID: "b" });
      data.set(observationKey(record("a"), "host"), "b");
    },
  ],
  [
    "two children, each with its own pointer",
    (data) => {
      put(data, record("a", { createdAt: 1 }));
      put(data, record("b", { sessionID: "other", createdAt: 2 }));
      put(data, record("c", { createdAt: 3 }));
    },
  ],
];

/** The definition both reads must keep: one `get` per observation key, over every edge. */
async function referenceCurrentEdges(ctx: Context) {
  const current = new Map<string, Edge>();
  const byOperation = new Map<string, Edge>();
  for (const edge of await edges(ctx)) {
    current.set(observationKey(edge, "host"), edge);
    byOperation.set(edge.operationID, edge);
  }
  for (const [key] of current) {
    const operationID = await ctx.storage.get(key);
    if (typeof operationID !== "string") continue;
    const edge = byOperation.get(operationID);
    if (edge && observationKey(edge, "host") === key) current.set(key, edge);
  }
  return [...current.values()];
}

for (const [name, seed] of stores)
  test(`currentness agrees with the full computation: ${name}`, async () => {
    const data = new Map<string, unknown>([["delegation/host-id", "host"]]);
    seed(data);
    const { storage } = countedStorage(data);
    const ctx = contextOf(storage);
    const full = await referenceCurrentEdges(ctx);
    expect(await currentEdges(ctx)).toEqual(full);
    // Callers hold edges read from storage, where an operation has one key; probe those, and
    // operations that were never recorded, under a recorded key and under none.
    const recorded = await edges(ctx);
    const probes = [...recorded, record("ghost"), record("lone", { sessionID: "lone" })];
    for (const edge of probes) {
      // For an operation stored under one key, `isCurrentEdge` means "some current edge has this
      // operation". A twin filed under another key breaks that contract and only has to take the
      // full computation below.
      const keys = new Set(
        recorded
          .filter((candidate) => candidate.operationID === edge.operationID)
          .map((entry) => observationKey(entry, "host")),
      );
      if (keys.size <= 1)
        expect(await isCurrentEdge(ctx, edge)).toBe(
          full.some((candidate) => candidate.operationID === edge.operationID),
        );
      expect(await currentEdgeFor(ctx, edge)).toEqual(
        full.find(
          (candidate) => observationKey(candidate, "host") === observationKey(edge, "host"),
        ),
      );
    }
  });
