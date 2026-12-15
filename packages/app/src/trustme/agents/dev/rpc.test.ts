// Contract parsing tests for the Trustme RPC seam (no UI): payload unwrapping and schema tolerance.
import { expect, test } from "nsh/test";
import type { OpenCodeApi } from "../../../core";
import { openAgentMain, readAgentsList, readPeopleList, shareAgent } from "../rpc";
import { parseAgentView, sameDirectory } from "../types";
import { parsePersonView } from "../../people/types";

const fakeApi = (reply: (method: string, input: unknown) => unknown): OpenCodeApi =>
  ({ rpc: async (method: string, input: unknown) => reply(method, input) }) as unknown as OpenCodeApi;

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error;
  }
}

test("readAgentsList unwraps { payload } and bare replies, drops malformed rows and defaults sharing", async () => {
  const rows = [
    {
      directory: "/agents/one/",
      name: "One",
      icon: { override: "data:image/png;base64,AAAA", color: "teal" },
      private: true,
      sharedWith: ["sam", 7, ""],
      mainSessionId: "ses_one",
    },
    { directory: "/agents/two", name: "Two" },
    { directory: "", name: "Broken" },
    { directory: "/agents/three" },
    "nope",
  ];
  const wrapped = await readAgentsList(fakeApi(() => ({ payload: { agents: rows } })));
  expect(wrapped.length).toBe(2);
  expect(wrapped[0]).toEqual({
    directory: "/agents/one/",
    name: "One",
    icon: { override: "data:image/png;base64,AAAA", color: "teal" },
    private: true,
    sharedWith: ["sam"],
    mainSessionId: "ses_one",
  });
  expect(wrapped[1]).toEqual({ directory: "/agents/two", name: "Two", private: false, sharedWith: [] });
  const bare = await readAgentsList(fakeApi(() => rows));
  expect(bare.length).toBe(2);
  const direct = await readAgentsList(fakeApi(() => ({ agents: rows })));
  expect(direct.length).toBe(2);
  expect(await failure(readAgentsList(fakeApi(() => ({ payload: { agents: "nope" } }))))).not.toBeNull();
});

test("people.list parses PersonView rows, only data:image avatars", async () => {
  const reply = await readPeopleList(
    fakeApi(() => ({
      payload: {
        me: "alex",
        people: [
          { id: "alex", name: "Alex", seesAll: true },
          { id: "sam", name: "Sam", avatar: "data:image/png;base64,AAAA", seesAll: false },
          { id: "robin", name: "Robin", avatar: "https://example.test/x.png" },
          { id: "", name: "Broken" },
        ],
      },
    })),
  );
  expect(reply.me).toBe("alex");
  expect(reply.people).toEqual([
    { id: "alex", name: "Alex", seesAll: true },
    { id: "sam", name: "Sam", avatar: "data:image/png;base64,AAAA", seesAll: false },
    { id: "robin", name: "Robin", seesAll: false },
  ]);
  expect(parsePersonView({ id: "x", name: "X", avatar: "javascript:alert(1)" })).toEqual({ id: "x", name: "X", seesAll: false });
});

test("agent.share and agent.main unwrap their payloads and reject malformed answers", async () => {
  const shared = await shareAgent(fakeApi(() => ({ payload: { agent: { directory: "/agents/one", name: "One", private: false, sharedWith: ["alex"] } } })) as unknown as OpenCodeApi, {
    directory: "/agents/one",
    private: false,
    sharedWith: ["alex"],
  });
  expect(shared.private).toBe(false);
  expect(shared.sharedWith).toEqual(["alex"]);
  const sessionId = await openAgentMain(fakeApi(() => ({ payload: { sessionId: "ses_main" } })), "/agents/one");
  expect(sessionId).toBe("ses_main");
  expect(await failure(openAgentMain(fakeApi(() => ({ payload: {} })), "/agents/one"))).not.toBeNull();
  expect(await failure(shareAgent(fakeApi(() => ({ payload: { agent: null } })), { directory: "/a", private: true, sharedWith: [] }))).not.toBeNull();
  expect(parseAgentView({ directory: "/a", name: "A" })).toEqual({ directory: "/a", name: "A", private: false, sharedWith: [] });
  expect(sameDirectory("/agents/one/", "/agents/one")).toBe(true);
  expect(sameDirectory("/agents/one", "/agents/two")).toBe(false);
});
