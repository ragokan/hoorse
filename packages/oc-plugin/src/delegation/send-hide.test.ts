import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import { registerSendWithSubagent } from "./send-hide.js";

type Handler = (event: never) => void;

/** Registers the hook the way OpenCode would. */
async function setup() {
  const hooks: { kind: string; handler: Handler }[] = [];
  const disposed: string[] = [];
  const ctx = {
    session: {
      hook: async (kind: string, handler: Handler) => {
        hooks.push({ kind, handler });
        return { dispose: async () => void disposed.push(kind) };
      },
    },
  } as unknown as Plugin.Context;
  const release = await registerSendWithSubagent(ctx);
  function request(kind: string, names: readonly string[]) {
    const event = {
      tools: Object.fromEntries(names.map((name) => [name, { description: name, input: {} }])),
    };
    for (const hook of hooks) if (hook.kind === kind) hook.handler(event as never);
    return Object.keys(event.tools);
  }
  return { request, release, disposed, kinds: hooks.map((hook) => hook.kind) };
}

const ROOT = ["subagent", "subagent_send", "peer_send", "question"];
const CHILD = ["peer_send", "question", "subagent_send"];

test("a session with the subagent tool keeps subagent_send in every request that carries it", async () => {
  const { request } = await setup();
  for (const kind of ["context", "compaction", "generate"])
    expect(request(kind, ROOT)).toEqual(ROOT);
});

test("a session without the subagent tool loses subagent_send, and only it, in context, compaction and generate", async () => {
  const { request } = await setup();
  for (const kind of ["context", "compaction", "generate"])
    // It still has peer_send to reply to a peer and the question tool to ask its parent.
    expect(request(kind, CHILD)).toEqual(["peer_send", "question"]);
});

test("a request without subagent_send is left as it is", async () => {
  const { request } = await setup();
  expect(request("context", ["read", "question"])).toEqual(["read", "question"]);
});

test("it hooks exactly context, compaction and generate, and releasing disposes them all", async () => {
  const { release, disposed, kinds } = await setup();
  expect(kinds).toEqual(["context", "compaction", "generate"]);
  release();
  expect(disposed.toSorted()).toEqual(["compaction", "context", "generate"]);
});

test("the plugin registers it", () => {
  const source = readFileSync(join(import.meta.dir, "../index.ts"), "utf8");
  expect(source).toContain("registerSendWithSubagent(ctx)");
});
