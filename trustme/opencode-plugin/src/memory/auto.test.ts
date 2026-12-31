import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import { standIn } from "../stand-in";
import { BURST_MESSAGES, memoryPrompt, parseCandidates, registerAutoMemory } from "./auto";

let root = "";
let agentDir = "";
let otherDir = "";
let settingsFile = "";

interface FakeSession {
  directory: string;
  parentID?: string;
  messages: unknown[];
}

const user = (time: number, text: string, author?: string) => ({
  type: "user",
  text,
  time: { created: time },
  ...(author === undefined ? {} : { metadata: { trustme: { author } } }),
});
const assistant = (time: number, text: string) => ({
  type: "assistant",
  time: { created: time },
  content: [{ type: "text", text }],
});

function fake(sessions: Record<string, FakeSession>, replies: string[], directory = agentDir) {
  const prompts: { sessionID: string; prompt: string }[] = [];
  const hooks: ((input: { sessionID: string }) => Promise<void>)[] = [];
  const ctx = standIn<Plugin.Context>({
    location: { directory },
    options: {},
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        const session = sessions[sessionID];
        if (!session) throw new Error("missing session");
        return {
          id: sessionID,
          location: { directory: session.directory },
          ...(session.parentID ? { parentID: session.parentID } : {}),
        };
      },
      context: async ({ sessionID }: { sessionID: string }) => sessions[sessionID]?.messages ?? [],
      generate: async (input: { sessionID: string; prompt: string }) => {
        prompts.push(input);
        return { text: replies.shift() ?? '{"memories":[]}' };
      },
      hook: async (name: string, callback: (input: { sessionID: string }) => Promise<void>) => {
        expect(name).toBe("experimental.idle");
        hooks.push(callback);
        return { dispose: async () => undefined };
      },
    },
  });
  return { ctx, prompts, hooks };
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "trustme-memory-auto-"));
  agentDir = join(root, "agents", "home");
  otherDir = join(root, "agents", "garden");
  await mkdir(agentDir, { recursive: true });
  await mkdir(otherDir, { recursive: true });
  settingsFile = join(root, "trustme-agents.json");
  await writeFile(settingsFile, JSON.stringify({ agents: { [agentDir]: {}, [otherDir]: {} } }));
});

afterAll(() => rm(root, { recursive: true, force: true }));

test("the prompt labels each message, needs a person's message, and keeps the newest text", () => {
  expect(memoryPrompt([user(1, "run the daily pass"), assistant(2, "done")])).toBeUndefined();
  const prompt = memoryPrompt([user(1, "I'm vegetarian", "alex"), assistant(2, "Noted.")]) ?? "";
  expect(prompt).toContain("[alex] I'm vegetarian\n\n[assistant] Noted.");
  expect(prompt).toContain('"memories"');
  const long = memoryPrompt([user(1, "x".repeat(20_000) + " the end", "sam")]) ?? "";
  expect(long).toContain("the end");
  expect(long.length).toBeLessThan(13_500);
});

test("an automation's prompt (OpenCode 2.6's synthetic message) reads as not a person's; other synthetic notes don't count", () => {
  const scheduled = (time: number, text: string) => ({
    type: "synthetic",
    text,
    time: { created: time },
    metadata: { source: "automation" },
  });
  const note = (time: number, text: string) => ({
    type: "synthetic",
    text,
    time: { created: time },
  });
  expect(memoryPrompt([scheduled(1, "run the daily pass"), assistant(2, "done")])).toBeUndefined();
  const prompt =
    memoryPrompt([
      user(1, "I'm vegetarian", "alex"),
      scheduled(2, "Plan the week"),
      assistant(3, "Planned."),
      note(4, "Image saved"),
    ]) ?? "";
  expect(prompt).toContain(
    "[alex] I'm vegetarian\n\n[not a person] Plan the week\n\n[assistant] Planned.",
  );
  expect(prompt).not.toContain("Image saved");
});
test("replies are read leniently and only for people who wrote", () => {
  const people = new Set(["alex"]);
  expect(parseCandidates("not json", people)).toEqual([]);
  expect(parseCandidates('```json\n{"memories":[]}\n```', people)).toEqual([]);
  const reply = JSON.stringify({
    memories: [
      { scope: "person", person: "alex", text: "  Alex is\nvegetarian " },
      { scope: "person", person: "sam", text: "Sam was not in this chat" },
      { scope: "agent", text: "Dinner is at seven" },
      { scope: "household", text: "Unknown scope" },
      { scope: "agent", text: "" },
    ],
  });
  expect(parseCandidates("Here: " + reply, people)).toEqual([
    { scope: "person", person: "alex", text: "Alex is vegetarian" },
    { scope: "agent", text: "Dinner is at seven" },
  ]);
  const many = {
    memories: Array.from({ length: 9 }, (_, n) => ({ scope: "agent", text: `Fact ${n}` })),
  };
  expect(parseCandidates(JSON.stringify(many), people)).toHaveLength(5);
});

test("a check saves new facts as automatic, skips duplicates, and never reads the same messages twice", async () => {
  await mkdir(join(agentDir, "memory"), { recursive: true });
  await writeFile(
    join(agentDir, "memory", "MEMORY.md"),
    "- 2026-12-01 · manual: Dinner is at seven\n",
  );
  const sessions: Record<string, FakeSession> = {
    chat: {
      directory: agentDir,
      messages: [user(10, "I'm vegetarian; dinner at seven", "alex"), assistant(11, "Noted.")],
    },
  };
  const { ctx, prompts } = fake(sessions, [
    JSON.stringify({
      memories: [
        { scope: "person", person: "alex", text: "Alex is vegetarian" },
        { scope: "agent", text: "dinner is at SEVEN" },
      ],
    }),
  ]);
  const auto = await registerAutoMemory(ctx, { root, settingsFile, memoryQuietMs: 60_000 });
  if (!auto) throw new Error("not registered");
  expect(await auto.check("chat")).toBe(1);
  expect(prompts).toHaveLength(1);
  expect(await readFile(join(root, "memory", "people", "alex.md"), "utf8")).toMatch(
    /^- \d{4}-\d{2}-\d{2} · automatic: Alex is vegetarian\n$/,
  );
  // The agent fact was already there (case and accents ignored): not added again.
  expect(await readFile(join(agentDir, "memory", "MEMORY.md"), "utf8")).toBe(
    "- 2026-12-01 · manual: Dinner is at seven\n",
  );
  // Nothing new since: no second request.
  expect(await auto.check("chat")).toBe(0);
  expect(prompts).toHaveLength(1);
  // A new message: only it is sent.
  sessions.chat?.messages.push(user(12, "Robin's birthday is in May", "alex"));
  await auto.check("chat");
  expect(prompts).toHaveLength(2);
  expect(prompts[1]?.prompt).toContain("Robin's birthday is in May");
  expect(prompts[1]?.prompt).not.toContain("vegetarian");
  await auto.dispose();
});

test("subagents, other folders and chats no person wrote in are not checked", async () => {
  const sessions: Record<string, FakeSession> = {
    sub: { directory: agentDir, parentID: "chat", messages: [user(1, "hello", "alex")] },
    elsewhere: { directory: otherDir, messages: [user(1, "hello", "alex")] },
    automation: { directory: agentDir, messages: [user(1, "run the pass"), assistant(2, "done")] },
  };
  const { ctx, prompts } = fake(sessions, []);
  const auto = await registerAutoMemory(ctx, { root, settingsFile });
  if (!auto) throw new Error("not registered");
  for (const id of ["sub", "elsewhere", "automation"]) expect(await auto.check(id)).toBe(0);
  expect(prompts).toHaveLength(0);
  await auto.dispose();
});

test("going idle checks after the quiet time, or at once after a burst of messages", async () => {
  const quiet: FakeSession = {
    directory: agentDir,
    messages: [user(100, "We moved to Porto", "sam")],
  };
  const burst: FakeSession = {
    directory: agentDir,
    messages: Array.from({ length: BURST_MESSAGES }, (_, n) =>
      user(200 + n, `message ${n}`, "sam"),
    ),
  };
  const { ctx, prompts, hooks } = fake({ quiet, burst }, []);
  const auto = await registerAutoMemory(ctx, { root, settingsFile, memoryQuietMs: 30 });
  const [idle] = hooks;
  if (!auto || !idle) throw new Error("not registered");
  await idle({ sessionID: "quiet" });
  expect(prompts).toHaveLength(0);
  for (let wait = 0; wait < 100 && prompts.length === 0; wait++) await Bun.sleep(10);
  expect(prompts.map((entry) => entry.sessionID)).toEqual(["quiet"]);
  await idle({ sessionID: "burst" });
  for (let wait = 0; wait < 100 && prompts.length < 2; wait++) await Bun.sleep(5);
  expect(prompts.map((entry) => entry.sessionID)).toEqual(["quiet", "burst"]);
  await auto.dispose();
});

test("agents keep each other's checked chats, so a reload doesn't ask about them again", async () => {
  const chats = (directory: string, ids: string[]) =>
    Object.fromEntries(
      ids.map((id) => [id, { directory, messages: [user(5, "I like tea", "alex")] }]),
    );
  const options = { root: join(root, "shared"), settingsFile };
  const home = fake(chats(agentDir, ["a0", "a1"]), []);
  const garden = fake(chats(otherDir, ["b0", "b1"]), [], otherDir);
  const first = (await registerAutoMemory(home.ctx, options))!;
  const second = (await registerAutoMemory(garden.ctx, options))!;
  for (const id of [0, 1]) {
    await first.check(`a${id}`);
    await second.check(`b${id}`);
  }
  expect(home.prompts).toHaveLength(2);
  const again = (await registerAutoMemory(home.ctx, options))!;
  await again.check("a1");
  expect(home.prompts).toHaveLength(2);
});

test("a chat an older file lost counts as checked until the update, so a deleted memory stays deleted", async () => {
  const options = { root: join(root, "older"), settingsFile };
  await mkdir(join(options.root, "memory"), { recursive: true });
  await writeFile(join(options.root, "memory", "automatic.json"), JSON.stringify({ kept: 3 }));
  const lost: FakeSession = { directory: agentDir, messages: [user(5, "I like tea", "alex")] };
  const kept: FakeSession = { directory: agentDir, messages: [user(5, "I like jam", "alex")] };
  const { ctx, prompts } = fake({ lost, kept }, []);
  // Again after a restart: the update's moment stays the first one.
  for (let start = 0; start < 2; start++) {
    const auto = (await registerAutoMemory(ctx, options))!;
    await auto.check("lost");
    await auto.dispose();
  }
  expect(prompts).toHaveLength(0);
  lost.messages.push(user(Date.now() + 1_000, "I like honey", "alex"));
  const auto = (await registerAutoMemory(ctx, options))!;
  await auto.check("lost");
  await auto.check("kept");
  expect(prompts.map(({ prompt }) => /I like (.*)/.exec(prompt)?.[1])).toEqual(["honey", "jam"]);
});

test("no root, no automatic memories", async () => {
  const { ctx } = fake({}, []);
  expect(await registerAutoMemory(ctx, { settingsFile })).toBeUndefined();
});
