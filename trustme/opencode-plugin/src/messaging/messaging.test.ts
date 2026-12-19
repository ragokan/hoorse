import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import { standIn } from "../stand-in";
import { createMessagingTools, resolveTarget } from "./tools";
import type { TrustmeToolsOptions } from "../settings/options";

interface PromptCall {
  sessionID: string;
  text: string;
  delivery?: string;
  metadata?: unknown;
}

let root = "";
let senderDir = "";
let targetDir = "";
let otherDir = "";
let selfDir = "";
let agentsFile = "";
let settingsFile = "";
const prompts: PromptCall[] = [];

function fakeContext(): Plugin.Context {
  return standIn<Plugin.Context>({
    location: { directory: senderDir },
    options: {},
    session: {
      prompt: async (input: PromptCall) => {
        prompts.push(input);
        return { id: "msg_inbox" };
      },
    },
  });
}

function toolFor(plugins: ReturnType<typeof createMessagingTools>) {
  const tool = plugins.find((entry) => entry.name === "message_agent");
  if (!tool) throw new Error("message_agent missing");
  return tool;
}

const toolContext = () =>
  standIn<ToolContext>({
    sessionID: "ses_sender",
    agent: "trustme",
    messageID: "msg_1",
    id: "call_1",
    signal: new AbortController().signal,
  });

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "trustme-messaging-"));
  senderDir = join(root, "agents", "trip-research");
  targetDir = join(root, "agents", "post-sorter");
  otherDir = join(root, "agents", "astronomi");
  selfDir = senderDir;
  await mkdir(senderDir, { recursive: true });
  await mkdir(targetDir, { recursive: true });
  await mkdir(otherDir, { recursive: true });
  agentsFile = join(root, "daemon", "agents.json");
  await mkdir(join(root, "daemon"), { recursive: true });
  await writeFile(
    agentsFile,
    JSON.stringify({
      agents: {
        [targetDir]: { private: true, sharedWith: ["alex"], mainSessionId: "ses_mail_main" },
        [otherDir]: { private: false, sharedWith: [] },
      },
    }),
  );
  settingsFile = join(root, "trustme-agents.json");
  await writeFile(
    settingsFile,
    JSON.stringify({
      agents: { [senderDir]: { messageAgents: [targetDir, otherDir, selfDir] } },
    }),
    { mode: 0o600 },
  );
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

function options(): TrustmeToolsOptions {
  return { root, agentsFile, settingsFile };
}

test("resolveTarget accepts a folder, a folder name, or a display name folded to the folder slug", () => {
  const allowed = [
    "/home/fixture/.trustme/agents/post-sorter",
    "/home/fixture/.trustme/agents/saglik-alex",
    "/home/fixture/.trustme/agents/trip-research",
  ];
  expect(resolveTarget("Post Sorter", allowed)).toBe(allowed[0]);
  expect(resolveTarget("post-sorter", allowed)).toBe(allowed[0]);
  expect(resolveTarget(allowed[0], allowed)).toBe(allowed[0]);
  expect(resolveTarget("Sağlık - Alex", allowed)).toBe(allowed[1]);
  expect(resolveTarget("Trip Research", allowed)).toBe(allowed[2]);
  expect(resolveTarget("Nobody", allowed)).toBeUndefined();
  expect(resolveTarget("", allowed)).toBeUndefined();
});

test("message_agent posts an authorless message to the allowed agent's main session", async () => {
  prompts.length = 0;
  const before = await readFile(agentsFile, "utf8");
  const plugins = createMessagingTools(fakeContext(), options());
  const result = await toolFor(plugins).execute(
    { to: "Post Sorter", text: "Please check today's mail." },
    toolContext(),
  );
  expect(result.content).toEqual([{ type: "text", text: "Sent your message to post-sorter." }]);
  expect(prompts).toEqual([
    {
      sessionID: "ses_mail_main",
      text: "Sent by agent trip-research.\n\nPlease check today's mail.",
      delivery: "queue",
    },
  ]);
  expect(prompts[0] && "metadata" in prompts[0] ? prompts[0].metadata : undefined).toBeUndefined();
  expect(await readFile(agentsFile, "utf8")).toBe(before);
});

test("message_agent accepts the target's full folder path too, and refuses a missing main session", async () => {
  prompts.length = 0;
  const plugins = createMessagingTools(fakeContext(), options());
  await toolFor(plugins).execute({ to: targetDir, text: "hello" }, toolContext());
  expect(prompts[0]?.sessionID).toBe("ses_mail_main");
  prompts.length = 0;
  await expect(
    toolFor(plugins).execute({ to: otherDir, text: "hello" }, toolContext()),
  ).rejects.toThrow("no main conversation yet");
  expect(prompts).toEqual([]);
});

test("message_agent refuses agents outside messageAgents, itself, and missing settings", async () => {
  prompts.length = 0;
  const limited = join(root, "limited.json");
  await writeFile(
    limited,
    JSON.stringify({ agents: { [senderDir]: { messageAgents: [targetDir] } } }),
    {
      mode: 0o600,
    },
  );
  const plugins = createMessagingTools(fakeContext(), { ...options(), settingsFile: limited });
  await expect(
    toolFor(plugins).execute({ to: "astronomi", text: "hello" }, toolContext()),
  ).rejects.toThrow("isn't one this agent can message");
  await expect(
    toolFor(plugins).execute({ to: "post-sorter", text: " " }, toolContext()),
  ).rejects.toThrow("Give the message text");
  await expect(
    toolFor(plugins).execute({ to: "post-sorter", text: "x".repeat(20_001) }, toolContext()),
  ).rejects.toThrow("too long");
  expect(prompts).toEqual([]);

  const off = createMessagingTools(fakeContext(), {
    ...options(),
    settingsFile: join(root, "missing.json"),
  });
  await expect(
    toolFor(off).execute({ to: "post-sorter", text: "hello" }, toolContext()),
  ).rejects.toThrow("isn't allowed to message other agents");

  const selfAllowed = createMessagingTools(fakeContext(), options());
  await expect(
    toolFor(selfAllowed).execute({ to: "trip-research", text: "hello" }, toolContext()),
  ).rejects.toThrow("can't message itself");
  expect(prompts).toEqual([]);
});
