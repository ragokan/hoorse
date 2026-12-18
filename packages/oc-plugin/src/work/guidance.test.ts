import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { registerWorkGuidance, TODO_GUIDANCE, WORK_GUIDANCE } from "./guidance.js";

test("the work guidance stays short: the prompt carries it in every root request", () => {
  expect(WORK_GUIDANCE.length).toBeLessThan(1000);
});

/** Runs the hooks a Plugin.Context received for one request, as OpenCode does. */
async function hooksOf() {
  const hooks: { kind: string; providerID?: string; handler: (event: never) => void }[] = [];
  const disposed: string[] = [];
  const ctx = {
    session: {
      hook: async (
        kind: string,
        handler: (event: never) => void,
        options?: { providerID?: string },
      ) => {
        hooks.push({ kind, providerID: options?.providerID, handler });
        return { dispose: async () => void disposed.push(kind) };
      },
    },
  } as unknown as Plugin.Context;
  const release = await registerWorkGuidance(ctx);
  function request(kind: string, providerID: string, tools: Record<string, unknown>) {
    const event = {
      system: [{ type: "text", text: "base" }],
      options: { claudeCodeInstructions: "base" } as Record<string, unknown>,
      tools,
    };
    for (const hook of hooks)
      if (hook.kind === kind && (hook.providerID === undefined || hook.providerID === providerID))
        hook.handler(event as never);
    return event;
  }
  return { request, release, disposed, kinds: new Set(hooks.map((hook) => hook.kind)) };
}

test("compaction gets the same guidance bytes as context, and generate and title get none", async () => {
  const { request, kinds } = await hooksOf();
  expect(kinds).toEqual(new Set(["context", "compaction"]));
  for (const provider of ["claude-agent", "openai"]) {
    const context = request("context", provider, { needs_user: {} });
    const compaction = request("compaction", provider, { needs_user: {} });
    expect(compaction.system).toEqual(context.system);
    expect(compaction.options).toEqual(context.options);
    expect(compaction.system.at(-1)).toEqual({ type: "text", text: WORK_GUIDANCE });
  }
  expect(
    request("context", "claude-agent", { needs_user: {} }).options.claudeCodeInstructions,
  ).toBe(WORK_GUIDANCE + "\n\nbase");
  expect(request("compaction", "openai", { needs_user: {} }).system).toEqual([
    { type: "text", text: "base" },
    { type: "text", text: WORK_GUIDANCE },
  ]);
});

test("the guidance follows the request's own tools, in compaction as in context", async () => {
  const { request } = await hooksOf();
  for (const kind of ["context", "compaction"]) {
    const event = request(kind, "claude-agent", { read: {} });
    expect(event.system).toEqual([{ type: "text", text: "base" }]);
    expect(event.options.claudeCodeInstructions).toBe("base");
  }
});

test("releasing the guidance disposes every hook it registered", async () => {
  const { release, disposed } = await hooksOf();
  release();
  expect(disposed.toSorted()).toEqual(["compaction", "compaction", "context", "context"]);
});

test("the task line is the user's wording, prefixed with its tool", () => {
  expect(TODO_GUIDANCE).toBe(
    "Tasks (todowrite): Keep task items short and plain. Update regularly.",
  );
});

test("every request with todowrite carries the task line, with or without the Work block, in context and compaction alike", async () => {
  const { request } = await hooksOf();
  for (const kind of ["context", "compaction"]) {
    const todo = request(kind, "openai", { todowrite: {} });
    expect(todo.system).toEqual([
      { type: "text", text: "base" },
      { type: "text", text: TODO_GUIDANCE },
    ]);
    // A subagent: todowrite without needs_user.
    expect(JSON.stringify(todo.system)).not.toContain("<work-card>");
    const both = request(kind, "openai", { needs_user: {}, todowrite: {} });
    expect(both.system).toEqual([
      { type: "text", text: "base" },
      { type: "text", text: WORK_GUIDANCE },
      { type: "text", text: TODO_GUIDANCE },
    ]);
    expect(request(kind, "claude-agent", { todowrite: {} }).options.claudeCodeInstructions).toBe(
      TODO_GUIDANCE + "\n\nbase",
    );
    expect(
      request(kind, "claude-agent", { needs_user: {}, todowrite: {} }).options
        .claudeCodeInstructions,
    ).toBe(WORK_GUIDANCE + "\n\n" + TODO_GUIDANCE + "\n\nbase");
    // Without the tool there is no line.
    const none = request(kind, "claude-agent", { needs_user: {}, read: {} });
    expect(JSON.stringify(none)).not.toContain("todowrite");
  }
});
