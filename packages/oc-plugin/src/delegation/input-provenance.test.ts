import { beforeEach, expect, mock, test } from "bun:test";
import type { Context } from "@opencode/plugin/promise/plugin";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import type { SessionPromptInput, SessionSyntheticInput } from "@opencode/client";
import { memoryStorage, testEdge } from "./fixture-state.js";

const prompts: SessionPromptInput[] = [];
const notices: SessionSyntheticInput[] = [];
const sessions = new Map<string, Record<string, unknown>>();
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
      const session = { ...input, time: {} };
      sessions.set(String(input.id), session);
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
mock.module("./service.js", () => ({ ownService: async () => client, meetsMinimum: () => true }));
mock.module("./cleanup.js", () => ({ startCleanup: async () => {} }));
mock.module("./input.js", () => ({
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
  sessions.set("parent", { id: "parent", agent: "worker", permissions: [], time: {} });
  sessions.set("child", { id: "child", parentID: "parent", agent: "worker", time: {} });
});

function fixture() {
  const data = new Map<string, unknown>([["delegation/host-id", "destination"]]);
  const ctx = {
    options: {},
    location: { directory: "/provenance-fixture" },
    agent: {
      get: async () => ({ data: { id: "worker", mode: "all" } }),
      list: async () => ({ data: [{ id: "worker", mode: "all" }] }),
    },
    permission: { assert: async () => {} },
    session: {
      ...client.session,
      prompt: async (input: SessionPromptInput) => {
        prompts.push(structuredClone(input));
      },
    },
    storage: memoryStorage(data),
  } as unknown as Context;
  const context = {
    sessionID: "parent",
    messageID: "message",
    id: "call",
    agent: "worker",
    signal: new AbortController().signal,
    progress: async () => {},
  } as unknown as ToolContext;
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
      expect(data.get(`delegation/send/${prompts[0]!.id}`)).toEqual(prompts[0]);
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
