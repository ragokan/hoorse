import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { authorFromMetadata, resolveAuthor } from "./author";

test("authorFromMetadata reads metadata.trustme.author and rejects malformed ids", () => {
  expect(authorFromMetadata({ trustme: { author: "alex" } })).toBe("alex");
  expect(authorFromMetadata({ trustme: { author: "a-person-2" } })).toBe("a-person-2");
  expect(authorFromMetadata({ trustme: { author: "Upper" } })).toBeUndefined();
  expect(authorFromMetadata({ trustme: { author: "has space" } })).toBeUndefined();
  expect(authorFromMetadata({ trustme: {} })).toBeUndefined();
  expect(authorFromMetadata({ other: { author: "alex" } })).toBeUndefined();
  expect(authorFromMetadata(undefined)).toBeUndefined();
  expect(authorFromMetadata("alex")).toBeUndefined();
});

interface Session {
  parentID?: string;
  messages: unknown[];
}

function contextWith(sessions: Record<string, Session>): Plugin.Context {
  return {
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        const session = sessions[sessionID];
        if (!session) throw new Error("missing session");
        return { id: sessionID, ...(session.parentID ? { parentID: session.parentID } : {}) };
      },
      context: async ({ sessionID }: { sessionID: string }) => {
        const session = sessions[sessionID];
        if (!session) throw new Error("missing session");
        return session.messages;
      },
    },
  } as unknown as Plugin.Context;
}

const user = (author?: string) => ({
  id: "msg",
  type: "user",
  ...(author === undefined ? {} : { metadata: { trustme: { author } } }),
});

test("resolveAuthor uses the latest user message's author, and stops at an authorless one", async () => {
  const sessions: Record<string, Session> = {
    main: { messages: [user("alex"), { id: "msg_a", type: "assistant" }, user("sam")] },
    automation: { messages: [user("alex"), user()] },
    empty: { messages: [] },
  };
  const ctx = contextWith(sessions);
  expect(await resolveAuthor(ctx, "main")).toBe("sam");
  expect(await resolveAuthor(ctx, "automation")).toBeUndefined();
  expect(await resolveAuthor(ctx, "empty")).toBeUndefined();
});

test("a subagent inherits the parent's author, but a subagent of an authorless turn has none", async () => {
  const sessions: Record<string, Session> = {
    main: { messages: [user("alex")] },
    child: { parentID: "main", messages: [user()] },
    automation: { parentID: "main", messages: [user()] },
    automationChild: { parentID: "automation", messages: [user()] },
  };
  // An automation main session's latest user message is authorless.
  sessions.main = { messages: [user("alex"), user()] };
  sessions.child = { parentID: "main", messages: [user()] };
  // A child whose parent still has the human turn keeps that author.
  sessions.human = { messages: [user("alex")] };
  sessions.humanChild = { parentID: "human", messages: [user()] };
  const ctx = contextWith(sessions);
  expect(await resolveAuthor(ctx, "humanChild")).toBe("alex");
  expect(await resolveAuthor(ctx, "automationChild")).toBeUndefined();
  expect(await resolveAuthor(ctx, "missing")).toBeUndefined();
});
