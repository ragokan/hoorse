// Contract parsing tests for the Trustme RPC seam (no UI): payload unwrapping and schema tolerance.
import { expect, test } from "nsh/test";
import type { OpenCodeApi } from "../../../core";
import { openAgentMain, readAgentsList, readPeopleList, shareAgent } from "../rpc";
import { parseAgentView, sameDirectory, type AgentView } from "../types";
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

test("readAgentsList unwraps { payload }, drops malformed rows and defaults sharing", async () => {
  const rows = [
    {
      directory: "/agents/one/",
      name: "One",
      icon: { override: "data:image/png;base64,AAAA", color: "teal" },
      owner: "alex",
      sharedWith: ["sam", 7, ""],
      mainSessionId: "ses_one",
      activity: { lastMessage: { text: "Done", time: 5, role: "user", author: "sam" }, running: true, needsYou: 2.7, unread: -1 },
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
    owner: "alex",
    sharedWith: ["sam"],
    mainSessionId: "ses_one",
    activity: { lastMessage: { text: "Done", time: 5, role: "user", author: "sam" }, running: true, needsYou: 2, unread: 0 },
  });
  expect(wrapped[1]).toEqual({ directory: "/agents/two", name: "Two", owner: "", sharedWith: [], activity: { running: false, needsYou: 0, unread: 0 } });
  const direct = await readAgentsList(fakeApi(() => ({ agents: rows })));
  expect(direct.length).toBe(2);
  expect(await failure(readAgentsList(fakeApi(() => ({ payload: { agents: "nope" } }))))).not.toBeNull();
});

test("the agents list asks only for the pictures it lacks, and works with a daemon that names none", async () => {
  const asked: unknown[] = [];
  const row = (name: string, icon?: Record<string, unknown>) => ({ directory: "/agents/" + name, name, ...(icon ? { icon } : {}) });
  const read = (rows: unknown[], held?: AgentView[]) =>
    readAgentsList(fakeApi((_method, input) => (asked.push(input), { payload: { agents: rows } })), held);
  const uri = (body: string) => "data:image/png;base64," + body;

  const first = await read([row("one", { override: uri("AA"), color: "teal", picture: "p1" }), row("two", { override: uri("BB"), picture: "p2" }), row("three", { color: "rose" })]);
  // One is unchanged and comes without its picture, two has a new one, three got its first.
  const second = await read([row("one", { color: "teal", picture: "p1" }), row("two", { override: uri("CC"), picture: "p3" }), row("three", { picture: "p1" })], first);
  expect(asked).toEqual([{ pictures: [] }, { pictures: ["p1", "p2"] }]);
  expect(second.map((agent) => agent.icon)).toEqual([
    { override: uri("AA"), color: "teal", picture: "p1" },
    { override: uri("CC"), picture: "p3" },
    { override: uri("AA"), picture: "p1" },
  ]);
  // A 0.1.10 daemon sends every picture and names none: nothing is asked for by name, and nothing held is shown for it.
  const old = await read([row("one", { override: uri("DD") }), row("two")], second);
  expect(old.map((agent) => agent.icon?.override)).toEqual([uri("DD"), undefined]);
  await read([], old);
  expect(asked.at(-1)).toEqual({ pictures: [] });
});

test("people.list parses PersonView rows, only data:image avatars", async () => {
  const reply = await readPeopleList(
    fakeApi(() => ({
      payload: {
        me: "alex",
        people: [
          { id: "alex", name: "Alex" },
          { id: "sam", name: "Sam", avatar: "data:image/png;base64,AAAA" },
          { id: "robin", name: "Robin", avatar: "https://example.test/x.png" },
          { id: "", name: "Broken" },
        ],
      },
    })),
  );
  expect(reply.me).toBe("alex");
  expect(reply.people).toEqual([
    { id: "alex", name: "Alex" },
    { id: "sam", name: "Sam", avatar: "data:image/png;base64,AAAA" },
    { id: "robin", name: "Robin" },
  ]);
  expect(parsePersonView({ id: "x", name: "X", avatar: "javascript:alert(1)" })).toEqual({ id: "x", name: "X" });
});

test("agent.share and agent.main unwrap their payloads and reject malformed answers", async () => {
  const shared = await shareAgent(fakeApi(() => ({ payload: { agent: { directory: "/agents/one", name: "One", owner: "sam", sharedWith: ["alex"] } } })) as unknown as OpenCodeApi, {
    directory: "/agents/one",
    sharedWith: ["alex"],
  });
  expect(shared.owner).toBe("sam");
  expect(shared.sharedWith).toEqual(["alex"]);
  const sessionId = await openAgentMain(fakeApi(() => ({ payload: { sessionId: "ses_main" } })), "/agents/one");
  expect(sessionId).toBe("ses_main");
  expect(await failure(openAgentMain(fakeApi(() => ({ payload: {} })), "/agents/one"))).not.toBeNull();
  expect(await failure(shareAgent(fakeApi(() => ({ payload: { agent: null } })), { directory: "/a", sharedWith: [] }))).not.toBeNull();
  expect(parseAgentView({ directory: "/a", name: "A" })).toEqual({ directory: "/a", name: "A", owner: "", sharedWith: [], activity: { running: false, needsYou: 0, unread: 0 } });
  expect(sameDirectory("/agents/one/", "/agents/one")).toBe(true);
  expect(sameDirectory("/agents/one", "/agents/two")).toBe(false);
});
