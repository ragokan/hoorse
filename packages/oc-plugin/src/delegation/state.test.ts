import { expect, test } from "bun:test";
import { OpenCode } from "@opencode/client";
import { Brand } from "effect";
import { memoryContext } from "../runtime/fixtures/storage.js";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import {
  currentEdgeFor,
  currentEdges,
  currentEdgesOf,
  digest,
  edges,
  observationKey,
  recordEdge,
} from "./state.js";
import { canonical } from "./values.js";
import { captureDiagnostics, captureProblems } from "../runtime/fixtures/problems.js";

function fixture() {
  const data = new Map<string, unknown>([["delegation/host-id", "source"]]);
  const sdk = OpenCode.make({ baseUrl: "http://127.0.0.1:1" });
  const ctx = {
    ...memoryContext(data),
    session: {
      ...sdk.session,
      ...sdk.experimental.session,
      hook: async () => {
        throw new Error("Unexpected session hook");
      },
      get: async ({ sessionID }: { sessionID: string }) => ({
        id: sessionID,
        projectID: "project",
        location: { directory: "/work" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 1, updated: 1 },
      }),
    },
  };
  const context: ToolContext = {
    agent: Brand.nominal<ToolContext["agent"]>()("worker"),
    progress: async () => {},
    tool: {
      call: () => {
        throw new Error("Unexpected tool call");
      },
    },
    sessionID: Brand.nominal<ToolContext["sessionID"]>()("parent"),
    messageID: Brand.nominal<ToolContext["messageID"]>()("message"),
    id: Brand.nominal<ToolContext["id"]>()("call"),
    signal: new AbortController().signal,
  };
  return { ctx, data, context };
}

/** A stored edge that also carries fields no current build writes. */
function legacyEdge(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    sourceHostID: "source",
    destinationHostID: "destination",
    parentSessionID: "parent",
    messageID: Brand.nominal<ToolContext["messageID"]>()("message"),
    callID: "call",
    sessionID: "child",
    operationID: digest("source/parent/message/call"),
    grantID: "grant",
    inputDigest: "input-digest",
    inputID: "input",
    noticeID: "notice",
    logicalDepth: 1,
    notifyOnFinish: true,
    background: true,
    keepAlive: true,
    permanent: true,
    group: null,
    kind: "native",
    createdAt: 1,
    extension: "preserved",
    ...overrides,
  };
}

/** A stored edge written by a build before the retired archive flag existed. */
function unflaggedEdge(overrides: Record<string, unknown> = {}) {
  const { permanent: _, ...row } = legacyEdge(overrides);
  return row;
}

test("an edge with retired fields loads without interpreting them or rewriting storage", async () => {
  const { ctx, data } = fixture();
  const saved = legacyEdge({ keepAlive: false, hidden: true });
  data.set(`delegation/edge/${saved.operationID}`, saved);
  data.set(observationKey(saved, "source"), saved.operationID);
  const before = structuredClone([...data]);
  const [edge] = await edges(ctx);
  expect(edge).toMatchObject({ kind: "native", inputDigest: saved.inputDigest, group: null });
  expect(edge).not.toHaveProperty("permanent");
  expect(edge).not.toHaveProperty("keepAlive");
  expect(edge).not.toHaveProperty("hidden");
  expect(edge).not.toHaveProperty("notifyOnFinish");
  expect(await currentEdges(ctx)).toEqual([edge]);
  expect([...data]).toEqual(before);
});

for (const [name, policy] of [
  ["no stored policy", undefined],
  ["old stored archive exemption", { permanent: true }],
  ["unrecognized stored policy", { retiredField: false }],
  ["stored exemption with other fields", { permanent: false, keepAlive: true }],
] as const) {
  test(`${name} is ignored when recording an edge`, async () => {
    const { ctx, data, context } = fixture();
    if (policy !== undefined) data.set("delegation/policy/child", policy);
    const recorded = await recordEdge(ctx, context, "child", { group: "crew" });
    expect(recorded).toMatchObject({ sessionID: "child", group: "crew" });
    expect(recorded).not.toHaveProperty("permanent");
    expect(Object.hasOwn(recorded, "keepAlive")).toBe(false);
    expect(data.get("delegation/policy/child")).toEqual(policy);
  });
}

test("new edge digests contain only current arguments", async () => {
  const { ctx, context } = fixture();
  const input = { group: "crew" };
  const recorded = await recordEdge(ctx, context, "child", input);
  expect(recorded.inputDigest).toBe(digest(canonical(input)));
  expect(await recordEdge(ctx, context, "child", input)).toEqual(recorded);
});

test("replay digests in the old background/hidden/exemption shapes no longer verify", async () => {
  for (const alternate of [
    { background: true, notifyOnFinish: true },
    { hidden: true },
    { permanent: true },
  ]) {
    const { ctx, data, context } = fixture();
    const input = { group: "crew" };
    const saved = legacyEdge({
      inputDigest: digest(canonical({ ...input, ...alternate })),
    });
    data.set(`delegation/edge/${saved.operationID}`, saved);
    await expect(recordEdge(ctx, context, "child", input)).rejects.toThrow(
      "Delegation call identity reused with different input",
    );
  }
});

test("stored policy rows are left untouched when an edge is recorded", async () => {
  const { ctx, data, context } = fixture();
  data.set("delegation/policy/child", { keepAlive: true, extension: "preserved" });
  await recordEdge(ctx, context, "child", {});
  expect(data.get("delegation/policy/child")).toEqual({
    keepAlive: true,
    extension: "preserved",
  });
});

test("stored edges with or without the retired archive flag load on every read, quietly", async () => {
  const { ctx, data } = fixture();
  const problems = captureProblems();
  const diagnostics = captureDiagnostics();
  const flagged = legacyEdge({ sessionID: "flagged-child", operationID: "flagged-operation" });
  const unflagged = unflaggedEdge({
    sessionID: "unflagged-child",
    operationID: "unflagged-operation",
  });
  for (const edge of [flagged, unflagged]) {
    data.set(`delegation/edge/${edge.operationID}`, edge);
    data.set(observationKey(edge, "source"), edge.operationID);
  }
  const before = structuredClone([...data]);
  for (let read = 0; read < 3; read++) {
    expect((await edges(ctx)).map((edge) => edge.sessionID).toSorted()).toEqual([
      "flagged-child",
      "unflagged-child",
    ]);
    expect((await currentEdges(ctx)).map((edge) => edge.sessionID).toSorted()).toEqual([
      "flagged-child",
      "unflagged-child",
    ]);
    expect(await currentEdgeFor(ctx, flagged)).toMatchObject({ sessionID: "flagged-child" });
    expect(await currentEdgeFor(ctx, unflagged)).toMatchObject({ sessionID: "unflagged-child" });
    for (const edge of await edges(ctx)) expect(edge).not.toHaveProperty("permanent");
  }
  expect([...data]).toEqual(before);
  expect(problems()).toEqual([]);
  expect(diagnostics()).toEqual([]);
});

test("a call replayed over an edge stored without the retired flag returns it", async () => {
  const { ctx, data, context } = fixture();
  const problems = captureProblems();
  const saved = unflaggedEdge({ inputDigest: digest(canonical({})) });
  data.set(`delegation/edge/${saved.operationID}`, saved);
  const recorded = await recordEdge(ctx, context, "child", {});
  expect(recorded).toMatchObject({ sessionID: "child", group: null });
  expect(recorded).not.toHaveProperty("permanent");
  expect(await edges(ctx)).toEqual([recorded]);
  expect(problems()).toEqual([]);
});

test("a parent's current edges are the full read's, without reading other parents' history", async () => {
  const { ctx: plain, data } = fixture();
  const prefixes: string[] = [];
  const scan: typeof plain.storage.scan = async (input) => {
    prefixes.push(input.prefix);
    return plain.storage.scan(input);
  };
  const ctx = { ...plain, storage: { ...plain.storage, scan } };
  const add = (
    parentSessionID: string,
    sessionID: string,
    operationID: string,
    createdAt: number,
  ) =>
    data.set(
      `delegation/edge/${operationID}`,
      legacyEdge({ parentSessionID, sessionID, operationID, createdAt }),
    );
  const point = (parentSessionID: string, sessionID: string, operationID: string) =>
    data.set(observationKey({ parentSessionID, sessionID }, "source"), operationID);
  const parents = ["parent", "older", "stale", "crowd", "nobody"];
  // Two operations on one child: the pointer names the later one.
  add("parent", "child-a", "a1", 1);
  add("parent", "child-a", "a2", 3);
  add("parent", "child-b", "b1", 2);
  point("parent", "child-a", "a2");
  point("parent", "child-b", "b1");
  // Records with no pointer, and a pointer whose edge can't be read.
  add("older", "child-c", "c1", 4);
  add("older", "child-c", "c2", 5);
  add("stale", "child-d", "d1", 6);
  point("stale", "child-d", "gone");
  for (let index = 0; index < 300; index++) {
    add("crowd", `child-${index}`, `crowd-${index}`, 10 + index);
    point("crowd", `child-${index}`, `crowd-${index}`);
  }
  const full = await currentEdges(ctx);
  for (const parent of parents)
    expect(await currentEdgesOf(ctx, parent)).toEqual(
      full
        .filter((edge) => edge.parentSessionID === parent)
        .toSorted((a, b) => a.createdAt - b.createdAt),
    );
  prefixes.length = 0;
  expect((await currentEdgesOf(ctx, "parent")).map((edge) => edge.operationID)).toEqual([
    "b1",
    "a2",
  ]);
  expect(prefixes).toEqual(["delegation/current/parent/"]);
  await recordEdge(ctx, fixture().context, "child-new", {});
  expect((await currentEdgesOf(ctx, "parent")).map((edge) => edge.sessionID)).toContain(
    "child-new",
  );
});

test("a delegation whose write fails half way leaves the parent's children as the full read has them", async () => {
  const { ctx: plain, context } = fixture();
  let failing = "";
  const set: typeof plain.storage.set = async (key, value) => {
    if (failing && key.startsWith(failing)) throw new Error("Storage is full");
    return plain.storage.set(key, value);
  };
  const ctx = { ...plain, storage: { ...plain.storage, set } };
  const call = (id: string) => ({ ...context, id: Brand.nominal<ToolContext["id"]>()(id) });
  const operations = async () => {
    // Sorted: two recorded in one millisecond have no order.
    const ids = (list: { operationID: string }[]) => list.map((edge) => edge.operationID).sort();
    const own = ids(await currentEdgesOf(ctx, "parent"));
    expect(own).toEqual(ids(await currentEdges(ctx)));
    return own;
  };
  const first = await recordEdge(ctx, call("first"), "child", {});
  expect(await operations()).toEqual([first.operationID]);
  for (const prefix of ["delegation/current/", "delegation/edge/"]) {
    failing = prefix;
    // A follow-up to the same child, and a new child.
    await expect(recordEdge(ctx, call("next"), "child", {})).rejects.toThrow("Storage is full");
    expect(await operations()).toEqual([first.operationID]);
    await expect(recordEdge(ctx, call("other"), "other-child", {})).rejects.toThrow(
      "Storage is full",
    );
    expect(await operations()).toEqual([first.operationID]);
  }
  // The same calls again, once storage takes writes.
  failing = "";
  const next = await recordEdge(ctx, call("next"), "child", {});
  const other = await recordEdge(ctx, call("other"), "other-child", {});
  expect(await operations()).toEqual([next.operationID, other.operationID].sort());
});
