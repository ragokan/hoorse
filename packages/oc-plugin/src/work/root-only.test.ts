import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import { registerWorkRootOnly } from "./root-only.js";
import { WORK_TOOL_NAMES } from "./tools.js";

type Handler = (event: never) => Promise<void> | void;

/** Registers the hook the way OpenCode would and answers `session.get` from `parents`. */
async function setup(parents: Record<string, string | undefined | Error>) {
  const hooks: { kind: string; handler: Handler }[] = [];
  const disposed: string[] = [];
  const lookups: string[] = [];
  const ctx = {
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        lookups.push(sessionID);
        const parent = parents[sessionID];
        if (parent instanceof Error) throw parent;
        return { id: sessionID, parentID: parent };
      },
      hook: async (kind: string, handler: Handler) => {
        hooks.push({ kind, handler });
        return { dispose: async () => void disposed.push(kind) };
      },
    },
  } as unknown as Plugin.Context;
  const release = await registerWorkRootOnly(ctx);
  async function request(kind: string, sessionID: string, names: readonly string[]) {
    const event = {
      sessionID,
      tools: Object.fromEntries(names.map((name) => [name, { description: name, input: {} }])),
    };
    for (const hook of hooks) if (hook.kind === kind) await hook.handler(event as never);
    return Object.keys(event.tools);
  }
  return { request, release, disposed, lookups, kinds: hooks.map((hook) => hook.kind) };
}

const OTHER = ["read", "question"];
const ALL = [...WORK_TOOL_NAMES, ...OTHER];

test("a root session keeps the Work tools in every request that carries them", async () => {
  const { request } = await setup({ ses_root: undefined });
  for (const kind of ["context", "compaction", "generate"])
    expect(await request(kind, "ses_root", ALL)).toEqual(ALL);
});

test("a subagent loses the Work tools, and only them, in context, compaction and generate", async () => {
  const { request } = await setup({ ses_child: "ses_root" });
  for (const kind of ["context", "compaction", "generate"])
    expect(await request(kind, "ses_child", ALL)).toEqual(OTHER);
});

test("a nested subagent loses them too", async () => {
  const { request } = await setup({ ses_grandchild: "ses_child" });
  expect(await request("context", "ses_grandchild", ALL)).toEqual(OTHER);
});

test("a request without the Work tools does no session lookup", async () => {
  const { request, lookups } = await setup({});
  expect(await request("context", "ses_any", OTHER)).toEqual(OTHER);
  expect(lookups).toEqual([]);
});

test("a failed session lookup hides the tools instead of leaking them to a subagent", async () => {
  const { request } = await setup({ ses_x: new Error("not reachable") });
  expect(await request("context", "ses_x", ALL)).toEqual(OTHER);
});

test("it hooks exactly context, compaction and generate, and releasing disposes them all", async () => {
  const { release, disposed, kinds } = await setup({});
  expect(kinds).toEqual(["context", "compaction", "generate"]);
  release();
  expect(disposed.toSorted()).toEqual(["compaction", "context", "generate"]);
});

test("the plugin registers it before the guidance, which reads the tools it leaves", () => {
  const source = readFileSync(join(import.meta.dir, "../index.ts"), "utf8");
  const rootOnly = source.indexOf("registerWorkRootOnly(ctx)");
  expect(rootOnly).toBeGreaterThan(-1);
  expect(rootOnly).toBeLessThan(source.indexOf("registerWorkGuidance(ctx)"));
});
