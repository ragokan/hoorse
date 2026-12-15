import { expect, test } from "bun:test";
import type { Context } from "@opencode/plugin/promise/plugin";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import {
  currentEdgeFor,
  currentEdges,
  digest,
  edges,
  observationKey,
  recordEdge,
} from "./state.js";
import { canonical } from "./values.js";
import { memoryStorage } from "./fixture-state.js";
import { captureDiagnostics, captureProblems } from "../runtime/fixtures/problems.js";

function fixture() {
  const data = new Map<string, unknown>([["delegation/host-id", "source"]]);
  const ctx = {
    storage: memoryStorage(data),
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID, time: {} }),
    },
  } as unknown as Context;
  const context = {
    sessionID: "parent",
    messageID: "message",
    id: "call",
    signal: new AbortController().signal,
  } as ToolContext;
  return { ctx, data, context };
}

/** A stored edge that also carries fields no current build writes. */
function legacyEdge(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    sourceHostID: "source",
    destinationHostID: "destination",
    parentSessionID: "parent",
    messageID: "message",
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

/** An edge row from before `permanent` existed. */
function preEdge(overrides: Record<string, unknown> = {}) {
  const { permanent: _, ...row } = legacyEdge(overrides);
  return row;
}

test("an edge with retired fields loads without interpreting them or rewriting storage", async () => {
  const { ctx, data } = fixture();
  const saved = legacyEdge({ keepAlive: false, hidden: true });
  data.set(`delegation/edge/${saved.operationID}`, saved);
  const before = structuredClone([...data]);
  const [edge] = await edges(ctx);
  expect(edge).toMatchObject({ permanent: true, kind: "native", inputDigest: saved.inputDigest });
  expect(edge).not.toHaveProperty("keepAlive");
  expect(edge).not.toHaveProperty("hidden");
  expect(edge).not.toHaveProperty("notifyOnFinish");
  expect(await currentEdges(ctx)).toEqual([edge!]);
  expect([...data]).toEqual(before);
});

for (const [name, policy, input, permanent] of [
  ["default", undefined, {}, false],
  ["new opt-in", undefined, { permanent: true }, true],
  ["unrecognized stored policy", { retiredField: false }, {}, false],
  ["explicit policy override", { permanent: false, keepAlive: true }, {}, false],
  ["explicit input override", { keepAlive: true }, { permanent: false }, false],
] as const) {
  test(`${name} records only the permanent policy`, async () => {
    const { ctx, data, context } = fixture();
    if (policy !== undefined) data.set("delegation/policy/child", policy);
    const recorded = await recordEdge(ctx, context, "child", input);
    expect(recorded).toMatchObject({ permanent });
    expect(Object.hasOwn(recorded, "keepAlive")).toBe(false);
    expect(data.get("delegation/policy/child")).toEqual({ ...policy, permanent });
  });
}

test("new edge digests contain only current arguments", async () => {
  const { ctx, context } = fixture();
  const recorded = await recordEdge(ctx, context, "child", { permanent: true });
  expect(recorded.inputDigest).toBe(digest(canonical({ permanent: true })));
  expect(await recordEdge(ctx, context, "child", { permanent: true })).toEqual(recorded);
});

test("replay digests in the old background/hidden shapes no longer verify", async () => {
  for (const alternate of [{ background: true, notifyOnFinish: true }, { hidden: true }]) {
    const { ctx, data, context } = fixture();
    const input = { permanent: true };
    const saved = legacyEdge({
      permanent: true,
      inputDigest: digest(canonical({ ...input, ...alternate })),
    });
    data.set(`delegation/edge/${saved.operationID}`, saved);
    await expect(recordEdge(ctx, context, "child", input)).rejects.toThrow(
      "Delegation call identity reused with different input",
    );
  }
});

test("policy normalization preserves unrelated stored fields", async () => {
  const { ctx, data, context } = fixture();
  data.set("delegation/policy/child", { keepAlive: true, extension: "preserved" });
  await recordEdge(ctx, context, "child", { permanent: false });
  expect(data.get("delegation/policy/child")).toEqual({
    permanent: false,
    keepAlive: true,
    extension: "preserved",
  });
});

test("stored edges from before `permanent` are skipped on every read, quietly", async () => {
  const { ctx, data } = fixture();
  const problems = captureProblems();
  const diagnostics = captureDiagnostics();
  const old = preEdge({ sessionID: "old-child", operationID: "old-operation" });
  const current = legacyEdge({ permanent: false });
  for (const edge of [old, current]) {
    data.set(`delegation/edge/${edge.operationID}`, edge);
    data.set(observationKey(edge, "source"), edge.operationID);
  }
  const before = structuredClone([...data]);
  for (let read = 0; read < 3; read++) {
    expect((await edges(ctx)).map((edge) => edge.sessionID)).toEqual(["child"]);
    expect((await currentEdges(ctx)).map((edge) => edge.sessionID)).toEqual(["child"]);
    expect(await currentEdgeFor(ctx, old)).toBeUndefined();
    expect(await currentEdgeFor(ctx, current)).toMatchObject({ permanent: false });
  }
  expect([...data]).toEqual(before);
  expect(problems()).toEqual([]);
  expect(diagnostics()).toEqual([]);
});

test("a call replayed over a pre-`permanent` edge records a current edge", async () => {
  const { ctx, data, context } = fixture();
  const problems = captureProblems();
  const saved = preEdge({ inputDigest: digest(canonical({})) });
  data.set(`delegation/edge/${saved.operationID}`, saved);
  const recorded = await recordEdge(ctx, context, "child", {});
  expect(recorded).toMatchObject({ permanent: false });
  expect(data.get(`delegation/edge/${saved.operationID}`)).toMatchObject({ permanent: false });
  expect(await edges(ctx)).toEqual([recorded]);
  expect(problems()).toEqual([]);
});
