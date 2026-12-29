import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { standIn } from "../../test-utils/stand-in";
import { registerWorkGuidance, TODO_GUIDANCE, WORK_GUIDANCE } from "./guidance.js";

test("the work guidance stays short: the prompt carries it in every root request", () => {
  expect(WORK_GUIDANCE.length).toBeLessThan(1000);
});

type Handler = (event: {
  system: { type: string; text: string }[];
  tools: Record<string, unknown>;
}) => void;

/** Runs the hooks a Plugin.Context received for one request, as OpenCode does. */
async function hooksOf() {
  const hooks: { kind: string; handler: Handler }[] = [];
  const disposed: string[] = [];
  const ctx = standIn<Plugin.Context>({
    session: {
      hook: async (kind: string, handler: Handler) => {
        hooks.push({ kind, handler });
        return { dispose: async () => void disposed.push(kind) };
      },
    },
  });
  const release = await registerWorkGuidance(ctx);
  function request(kind: string, tools: Record<string, unknown>) {
    const event = { system: [{ type: "text", text: "base" }], tools };
    for (const hook of hooks) if (hook.kind === kind) hook.handler(event);
    return event;
  }
  return { request, release, disposed, kinds: new Set(hooks.map((hook) => hook.kind)) };
}

test("compaction gets the same guidance bytes as context, and generate and title get none", async () => {
  const { request, kinds } = await hooksOf();
  expect(kinds).toEqual(new Set(["context", "compaction"]));
  for (const kind of kinds)
    expect(request(kind, { needs_user: {} }).system).toEqual([
      { type: "text", text: "base" },
      { type: "text", text: WORK_GUIDANCE },
    ]);
});

test("the guidance follows the request's own tools, in compaction as in context", async () => {
  const { request } = await hooksOf();
  for (const kind of ["context", "compaction"]) {
    expect(request(kind, { read: {} }).system).toEqual([{ type: "text", text: "base" }]);
  }
});

test("releasing the guidance disposes every hook it registered", async () => {
  const { release, disposed } = await hooksOf();
  await release();
  expect(disposed.toSorted()).toEqual(["compaction", "context"]);
});

test("every request with todowrite carries the task line, with or without the Work block, in context and compaction alike", async () => {
  const { request } = await hooksOf();
  for (const kind of ["context", "compaction"]) {
    const todo = request(kind, { todowrite: {} });
    expect(todo.system).toEqual([
      { type: "text", text: "base" },
      { type: "text", text: TODO_GUIDANCE },
    ]);
    // A subagent: todowrite without needs_user.
    expect(JSON.stringify(todo.system)).not.toContain("<work-card>");
    const both = request(kind, { needs_user: {}, todowrite: {} });
    expect(both.system).toEqual([
      { type: "text", text: "base" },
      { type: "text", text: WORK_GUIDANCE },
      { type: "text", text: TODO_GUIDANCE },
    ]);
    // Without the tool there is no line.
    const none = request(kind, { needs_user: {}, read: {} });
    expect(JSON.stringify(none)).not.toContain("todowrite");
  }
});
