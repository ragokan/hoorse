import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import type { Info, ToolContext } from "@opencode/plugin/promise/tool";
import { standIn } from "../stand-in";
import { createMemoryTools } from "./tools";

let root = "";
let agentDir = "";
let settingsFile = "";

interface Session {
  parentID?: string;
  messages: unknown[];
}

const user = (author?: string) => ({
  id: "msg",
  type: "user",
  ...(author === undefined ? {} : { metadata: { trustme: { author } } }),
});

const sessions: Record<string, Session> = {
  alex: { messages: [user("alex")] },
  sam: { messages: [user("sam")] },
  automation: { messages: [user()] },
  // A subagent's session has no user message with an author: it inherits its parent's.
  helper: { parentID: "alex", messages: [user()] },
};

function contextIn(directory: string): Plugin.Context {
  return standIn<Plugin.Context>({
    location: { directory },
    options: {},
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        const session = sessions[sessionID];
        if (!session) throw new Error("missing session");
        return { id: sessionID, ...(session.parentID ? { parentID: session.parentID } : {}) };
      },
      context: async ({ sessionID }: { sessionID: string }) => sessions[sessionID]?.messages ?? [],
    },
  });
}

const callIn = (directory: string) => {
  const tools = createMemoryTools(contextIn(directory), { root, settingsFile });
  return async (name: string, sessionID: string, input: Record<string, unknown>) => {
    const tool = tools.find((entry: Info) => entry.name === name);
    if (!tool) throw new Error(name + " missing");
    const result = await tool.execute(
      input,
      standIn<ToolContext>({
        sessionID,
        agent: "trustme",
        messageID: "msg_1",
        id: "call_1",
        signal: new AbortController().signal,
      }),
    );
    const parts = Array.isArray(result.content) ? result.content : [];
    return parts.map((part) => (part.type === "text" ? part.text : "")).join("\n");
  };
};

const idOf = (text: string) => /\[([0-9a-f]{10})\]/.exec(text)?.[1] ?? "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "trustme-memory-tools-"));
  agentDir = join(root, "agents", "home");
  await mkdir(agentDir, { recursive: true });
  settingsFile = join(root, "trustme-agents.json");
  await writeFile(settingsFile, JSON.stringify({ agents: { [agentDir]: { model: "m" } } }));
});

afterAll(() => rm(root, { recursive: true, force: true }));

test("the tools refuse outside an agent's folder", async () => {
  const elsewhere = join(root, "projects", "other");
  await mkdir(elsewhere, { recursive: true });
  const call = callIn(elsewhere);
  for (const [name, input] of [
    ["memory_search", { query: "x" }],
    ["memory_read", { scope: "agent" }],
    ["memory_add", { scope: "agent", text: "x" }],
    ["memory_update", { id: "0123456789", text: "x" }],
    ["memory_remove", { id: "0123456789" }],
  ] as const)
    await expect(call(name, "alex", input)).rejects.toThrow("only in an agent's own folder");
});

test("a person's memories are theirs alone; the agent's are shared", async () => {
  const call = callIn(agentDir);
  expect(
    await call("memory_add", "alex", { scope: "person", text: "Alex takes the 8:10 bus" }),
  ).toContain("person memories");
  expect(
    await call("memory_add", "sam", { scope: "agent", text: "Movie night is on Fridays" }),
  ).toContain("agent memories");

  expect((await stat(join(root, "memory", "people", "alex.md"))).mode & 0o777).toBe(0o600);
  expect(await readFile(join(agentDir, "memory", "MEMORY.md"), "utf8")).toContain(
    "· manual: Movie night is on Fridays",
  );

  const alexSees = await call("memory_search", "alex", { query: "bus" });
  expect(alexSees).toContain("(person, alex.md)");
  expect(await call("memory_search", "sam", { query: "bus" })).toBe("No memories match.");
  expect(await call("memory_search", "sam", { query: "movie" })).toContain("(agent, MEMORY.md)");
  expect(await call("memory_read", "sam", { scope: "person" })).toBe(
    "There are no person memories in sam.md yet.",
  );
  expect(await call("memory_read", "alex", { scope: "person" })).toContain(
    "Alex takes the 8:10 bus",
  );

  // Sam can't reach Alex's entry by its id.
  const alexId = idOf(alexSees);
  await expect(call("memory_update", "sam", { id: alexId, text: "Changed" })).rejects.toThrow(
    "search again",
  );
  await expect(call("memory_remove", "sam", { id: alexId })).rejects.toThrow("search again");
  // A subagent of Alex's turn works for Alex.
  expect(await call("memory_search", "helper", { query: "bus", scope: "person" })).toContain(
    "Alex takes",
  );
});

test("a turn no person started has the agent's memories only", async () => {
  const call = callIn(agentDir);
  const refused = "wasn't started by a person";
  await expect(call("memory_add", "automation", { scope: "person", text: "x" })).rejects.toThrow(
    refused,
  );
  await expect(call("memory_read", "automation", { scope: "person" })).rejects.toThrow(refused);
  await expect(
    call("memory_search", "automation", { query: "bus", scope: "person" }),
  ).rejects.toThrow(refused);
  expect(await call("memory_search", "automation", { query: "bus" })).toBe("No memories match.");
  expect(
    await call("memory_add", "automation", { scope: "agent", text: "The daily pass runs at nine" }),
  ).toContain("agent memories");
});

test("update and remove work by id, in either scope", async () => {
  const call = callIn(agentDir);
  const agentId = idOf(await call("memory_search", "alex", { query: "movie" }));
  const updated = await call("memory_update", "alex", {
    id: agentId,
    text: "Movie night moved to Saturdays",
  });
  expect(updated).toMatch(/^Updated; its id is now \[[0-9a-f]{10}\]\.$/);
  expect(await call("memory_search", "sam", { query: "saturdays" })).toContain("Movie night moved");
  expect(await call("memory_search", "sam", { query: "fridays" })).toBe("No memories match.");

  const personId = idOf(await call("memory_search", "alex", { query: "bus", scope: "person" }));
  expect(await call("memory_remove", "alex", { id: personId })).toBe("Removed.");
  expect(await call("memory_search", "alex", { query: "bus" })).toBe("No memories match.");
});

test("read shows ids, refuses paths outside memory/, and takes topic files", async () => {
  const call = callIn(agentDir);
  await writeFile(
    join(agentDir, "memory", "trips.md"),
    "# Trips\n- 2026-12-01 · manual: Lisbon in spring\n",
  );
  const shown = await call("memory_read", "alex", { scope: "agent", file: "trips.md" });
  expect(shown).toMatch(/^# Trips\n\[[0-9a-f]{10}\] - 2026-12-01 · manual: Lisbon in spring\n$/);
  await expect(
    call("memory_read", "alex", { scope: "agent", file: "../trustme-agents.json" }),
  ).rejects.toThrow("inside memory/");
  await expect(call("memory_read", "alex", { scope: "all" })).rejects.toThrow("scope");
  expect(await call("memory_read", "alex", { scope: "agent", file: "none.md" })).toBe(
    "There are no agent memories in none.md yet.",
  );
});
