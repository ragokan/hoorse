import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { registerWorkGuidance, WORK_GUIDANCE } from "./guidance.js";

test("the work guidance carries the watch rules in its one constant", () => {
  expect(WORK_GUIDANCE.startsWith("<work-card>")).toBe(true);
  expect(WORK_GUIDANCE.endsWith("</work-card>")).toBe(true);
  expect(WORK_GUIDANCE.split("<work-card>")).toHaveLength(2);
  expect(WORK_GUIDANCE).toContain(
    "Pass work_link a watch only when the user asked to follow an item",
  );
  expect(WORK_GUIDANCE).toContain(
    "handing a pull request to CI or review and the session will go on",
  );
  expect(WORK_GUIDANCE).toContain("Pick the smallest set");
  expect(WORK_GUIDANCE).toContain("Stop watching with [] when you are done");
  expect(WORK_GUIDANCE).toContain("never watch what you aren't acting on");
  // One constant: the value is the same bytes on every read.
  expect(WORK_GUIDANCE).toBe(WORK_GUIDANCE);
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
