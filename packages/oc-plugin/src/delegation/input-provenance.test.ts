import { OpenCode } from "@opencode/client";
import { memoryContext } from "../runtime/fixtures/storage.js";
import { Agent, Location } from "@opencode/plugin";
import { beforeEach, expect, mock, test } from "bun:test";
import type { Context } from "@opencode/plugin/promise/plugin";
import { Brand, Schema } from "effect";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import type { SessionInfo, SessionPromptInput, SessionSyntheticInput } from "@opencode/client";
import { testEdge } from "./fixture-state.js";

const prompts: SessionPromptInput[] = [];
const notices: SessionSyntheticInput[] = [];
const sessions = new Map<string, SessionInfo>();
const details = {
  projectID: "project",
  location: { directory: "/fixture" },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 0, updated: 0 },
};
const client = {
  config: {
    get: async () => [{ type: "document", info: { experimental: { subagent_depth: 8 } } }],
  },
  session: {
    get: async ({ sessionID }: { sessionID: string }) => {
      const session = sessions.get(sessionID);
      if (!session)
        throw Object.assign(new Error("Missing fixture session"), {
          _tag: "SessionNotFoundError",
          sessionID,
        });
      return session;
    },
    prompt: async () => {
      throw new Error("The native HTTP prompt would unarchive the target");
    },
    synthetic: async (input: SessionSyntheticInput) => {
      notices.push(structuredClone(input));
    },
    create: async (input: Record<string, unknown>) => {
      if (typeof input.id !== "string") throw new Error("Missing fixture session ID");
      const session = { ...input, ...details, id: input.id };
      sessions.set(session.id, session);
      return session;
    },
    hook: async () => ({ dispose: async () => {} }),
    inbox: { list: async () => [] },
    active: async () => ({}),
    message: {
      get: async () => {
        throw Object.assign(new Error("Missing fixture message"), { _tag: "MessageNotFoundError" });
      },
    },
  },
};
await mock.module("./service.js", () => ({
  ownService: async () => client,
  meetsMinimum: () => true,
}));
await mock.module("./cleanup.js", () => ({ startCleanup: async () => {} }));
await mock.module("./input.js", () => ({
  watchLocalInput: async () => undefined,
  readObservation: async () => undefined,
  waitForInput: async () => undefined,
}));
const { createDelegation } = await import("./tools.js");
const { deliverAttention } = await import("./attention.js");

beforeEach(() => {
  prompts.length = 0;
  notices.length = 0;
  sessions.clear();
  sessions.set("parent", { id: "parent", agent: "worker", permissions: [], ...details });
  sessions.set("child", { id: "child", parentID: "parent", agent: "worker", ...details });
});

function fixture() {
  const data = new Map<string, unknown>([["delegation/host-id", "destination"]]);
  const sdk = OpenCode.make({ baseUrl: "http://sessions.invalid" });
  const directory = "/provenance-fixture";
  const location = Schema.decodeUnknownSync(Location.Info)({
    directory,
    project: { id: "fixture", directory, canonical: directory },
  });
  const worker = { ...Agent.Info.default(Agent.ID.make("worker")), mode: "all" as const };
  function unsupported(): never {
    throw new Error("Unexpected plugin call");
  }
  const ctx: Context = {
    ...memoryContext(data),
    options: {},
    location,
    agent: {
      ...sdk.agent,
      transform: unsupported,
      reload: unsupported,
      get: async () => ({ location, data: worker }),
      list: async () => ({ location, data: [worker] }),
    },
    permission: { ...sdk.permission, hook: unsupported, assert: async () => {} },
    session: {
      ...sdk.session,
      wait: sdk.experimental.session.wait,
      instructions: sdk.experimental.session.instructions,
      get: client.session.get,
      hook: client.session.hook,
      prompt: async (input: SessionPromptInput) => {
        prompts.push(structuredClone(input));
        return {
          type: "user",
          id: input.id ?? "message",
          sessionID: input.sessionID,
          payload: { text: input.text },
          time: { created: 0 },
          delivery: input.delivery ?? "queue",
        };
      },
    },
  };
  const context = {
    tool: {
      call: () => {
        throw new Error("Unexpected nested tool call");
      },
    },
    sessionID: Brand.nominal<ToolContext["sessionID"]>()("parent"),
    messageID: Brand.nominal<ToolContext["messageID"]>()("message"),
    id: Brand.nominal<ToolContext["id"]>()("call"),
    agent: Brand.nominal<ToolContext["agent"]>()("worker"),
    signal: new AbortController().signal,
    progress: async () => {},
  } satisfies ToolContext;
  return { ctx, context, data };
}

const edge = testEdge({
  sessionID: "child",
  inputDigest: "input-digest",
});

test.each(["queue", "steer"])(
  "local %s sends retain explicit parent provenance",
  async (delivery) => {
    const { ctx, context, data } = fixture();
    const delegation = await createDelegation(ctx);
    try {
      await delegation.tools
        .find((tool) => tool.name === "subagent_send")!
        .execute({ sessionID: "child", prompt: "New child work", delivery }, context);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toMatchObject({
        sessionID: "child",
        text: "New child work",
        delivery,
        metadata: { opencodeImprovedInput: { type: "parent-work", kind: "parent-send" } },
      });
      expect(data.get(`delegation/send/${prompts[0].id}`)).toEqual(prompts[0]);
    } finally {
      await delegation.close();
    }
  },
);

test("child input and incomplete-attention notices are automatic, with routing metadata retained", async () => {
  const { ctx, data } = fixture();
  data.set(`delegation/edge/${edge.operationID}`, edge);
  await deliverAttention(ctx, edge, {
    terminal: false,
    attentionComplete: false,
    attentionLimited: true,
    pendingInput: [
      {
        kind: "permission",
        hostID: "destination",
        sessionID: edge.sessionID,
        requestID: "permission",
        title: "Permission needed",
      },
    ],
  });
  expect(notices).toHaveLength(2);
  expect(notices[0]?.metadata).toMatchObject({
    source: "subagent",
    state: "permission-required",
    requestID: "permission",
    childID: edge.sessionID,
    opencodeImprovedInput: { type: "automatic", kind: "child-input" },
  });
  expect(notices[1]?.metadata).toMatchObject({
    source: "subagent",
    state: "input-overflow",
    childID: edge.sessionID,
    opencodeImprovedInput: { type: "automatic", kind: "attention" },
  });
});
