import type { AgentInfo } from "@opencode/client";
import { Agent } from "@opencode/plugin";
import { expect, test } from "bun:test";
import { removedAgentsApplied, type AgentRemovalSnapshot } from "./agent-removal";

const id = "worker";
const builtin = Agent.Info.default(Agent.ID.make(id));
const before: AgentRemovalSnapshot = { catalog: [], documents: [] };

/** Whether the catalog row for `worker` is what config restores after its override is removed. */
const applied = (current: AgentInfo) =>
  removedAgentsApplied([current], new Set([id]), [], new Map([[id, builtin]]), before);
const withBody = (body: Record<string, unknown>): AgentInfo => {
  const row = structuredClone(builtin);
  row.request.body = body as AgentInfo["request"]["body"];
  return row;
};

test("a catalog row equal to the restored agent counts as applied", async () => {
  expect(await applied(structuredClone(builtin))).toBe(true);
});

test("a differing field, or a key that is merely undefined, is not applied", async () => {
  expect(await applied({ ...structuredClone(builtin), description: "other" })).toBe(false);
  expect(await applied(withBody({ extra: undefined }))).toBe(false);
  expect(await applied(withBody({ extra: 1 }))).toBe(false);
});

test("a body without a prototype equals the restored plain body", async () => {
  expect(await applied(withBody(Object.assign(Object.create(null), {})))).toBe(true);
});
