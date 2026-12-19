import { expect, test } from "bun:test";
import { OpenCode } from "@opencode/client";
import { Brand } from "effect";
import { memoryContext } from "../runtime/fixtures/storage.js";
import type { SessionContext, SessionHooks, SessionDomain } from "@opencode/plugin/promise/session";
import { registerSendWithSubagent } from "./send-hide.js";

/** Registers the hook the way OpenCode would. */
async function setup() {
  const sdk = OpenCode.make({ baseUrl: "http://127.0.0.1:1" });
  const hooks: { [K in keyof SessionHooks]?: (event: SessionHooks[K]) => Promise<void> | void } =
    {};

  const kinds: string[] = [];
  const disposed: string[] = [];
  const hook: SessionDomain["hook"] = async (kind, handler) => {
    kinds.push(kind);
    Object.assign(hooks, { [kind]: handler });
    return { dispose: async () => void disposed.push(kind) };
  };
  const release = await registerSendWithSubagent({
    ...memoryContext(),
    session: { ...sdk.session, ...sdk.experimental.session, hook },
  });
  async function request(kind: "context" | "compaction" | "generate", names: readonly string[]) {
    const event: SessionContext = {
      sessionID: Brand.nominal<SessionContext["sessionID"]>()("session"),
      agent: Brand.nominal<SessionContext["agent"]>()("worker"),
      model: {
        providerID: Brand.nominal<SessionContext["model"]["providerID"]>()("provider"),
        id: Brand.nominal<SessionContext["model"]["id"]>()("model"),
      },
      system: [],
      options: {},
      messages: [],
      tools: Object.fromEntries(names.map((name) => [name, { description: name, input: {} }])),
    };
    await hooks[kind]?.(event);
    return Object.keys(event.tools);
  }
  return { request, release, disposed, kinds };
}

const ROOT = ["subagent", "subagent_send", "peer_send", "question"];
const CHILD = ["peer_send", "question", "subagent_send"];

test("a session with the subagent tool keeps subagent_send in every request that carries it", async () => {
  const { request } = await setup();
  for (const kind of ["context", "compaction", "generate"] as const)
    expect(await request(kind, ROOT)).toEqual(ROOT);
});

test("a session without the subagent tool loses subagent_send, and only it, in context, compaction and generate", async () => {
  const { request } = await setup();
  for (const kind of ["context", "compaction", "generate"] as const)
    // It still has peer_send to reply to a peer and the question tool to ask its parent.
    expect(await request(kind, CHILD)).toEqual(["peer_send", "question"]);
});

test("a request without subagent_send is left as it is", async () => {
  const { request } = await setup();
  expect(await request("context", ["read", "question"])).toEqual(["read", "question"]);
});

test("it hooks exactly context, compaction and generate, and releasing disposes them all", async () => {
  const { release, disposed, kinds } = await setup();
  expect(kinds).toEqual(["context", "compaction", "generate"]);
  await release();
  expect(disposed.toSorted()).toEqual(["compaction", "context", "generate"]);
});
