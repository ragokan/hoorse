// message_agent: one agent sends a message into another agent's main session, only to the
// folders its trustme-agents.json entry lists in messageAgents. The message is posted as an
// authorless user message (no metadata.trustme.author) starting with "Sent by agent <name>." so
// the receiving turn knows no person started it. agents.json is read, never written.
import { readFile, realpath } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { Plugin } from "@opencode/plugin";
import type { Info, ToolContext } from "@opencode/plugin/promise/tool";
import { readAgentSettings } from "../settings/agents";
import type { TrustmeToolsOptions } from "../settings/options";

const MAX_TEXT = 20_000;
const MAX_TO = 512;

const fold = (value: string) =>
  value
    .replace(/ı/g, "i")
    .replace(/İ/g, "i")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const trimSlash = (value: string) => value.replace(/\/+$/, "");

async function canonical(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}

/** A target named by folder, folder name, or the agent's display name folded to its folder slug. */
export function resolveTarget(to: string, allowed: readonly string[]): string | undefined {
  const wanted = to.trim();
  if (!wanted) return undefined;
  const byDir = allowed.find((dir) => trimSlash(wanted) === trimSlash(dir));
  if (byDir !== undefined) return byDir;
  const folded = fold(wanted);
  const byName = allowed.filter(
    (dir) =>
      basename(trimSlash(dir)).toLowerCase() === wanted.toLowerCase() ||
      fold(basename(trimSlash(dir))) === folded,
  );
  if (byName.length === 1) return byName[0];
  return undefined;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

async function mainSessionFor(agentsFile: string, targetDir: string): Promise<string | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(agentsFile, "utf8"));
  } catch {
    throw new Error("The agents list couldn't be read.");
  }
  if (!isObject(parsed) || !isObject(parsed.agents)) return undefined;
  const wanted = await canonical(targetDir);
  for (const [dir, entry] of Object.entries(parsed.agents)) {
    if ((await canonical(dir)) !== wanted) continue;
    if (!isObject(entry)) return undefined;
    const sessionID = entry.mainSessionId;
    return typeof sessionID === "string" && sessionID.length > 0 && sessionID.length <= 256
      ? sessionID
      : undefined;
  }
  return undefined;
}

const schema = {
  type: "object",
  properties: {
    to: {
      type: "string",
      minLength: 1,
      maxLength: MAX_TO,
      description: "The other agent's name or folder (as listed as reachable for this agent).",
    },
    text: {
      type: "string",
      minLength: 1,
      maxLength: MAX_TEXT,
      description: "The message. Include everything the other agent needs.",
    },
  },
  required: ["to", "text"],
  additionalProperties: false,
} as const;

export function createMessagingTools(ctx: Plugin.Context, options: TrustmeToolsOptions): Info[] {
  const senderDir = ctx.location.directory;
  const senderName = basename(trimSlash(senderDir));
  const tool: Info = {
    name: "message_agent",
    description:
      "Send a message to another agent's main conversation. Only agents this one is allowed to reach are accepted. The message starts an authorless turn in that agent's main session; it is not from a person.",
    input: schema as unknown as Info["input"],
    async execute(rawInput: unknown, _context: ToolContext) {
      if (!isObject(rawInput)) throw new Error("Give to (an agent name or folder) and text.");
      const to = rawInput.to;
      const text = rawInput.text;
      if (typeof to !== "string" || to.trim() === "" || to.length > MAX_TO)
        throw new Error("Give the other agent's name or folder in to.");
      if (typeof text !== "string" || text.trim() === "") throw new Error("Give the message text.");
      if (text.length > MAX_TEXT)
        throw new Error("The message is too long (at most " + MAX_TEXT + " characters).");
      const settings = await readAgentSettings(options, senderDir);
      const allowed = settings.messageAgents ?? [];
      if (allowed.length === 0)
        throw new Error("This agent isn't allowed to message other agents.");
      const targetDir = resolveTarget(to, allowed);
      if (targetDir === undefined)
        throw new Error(
          "That agent isn't one this agent can message. Allowed: " +
            allowed.map((dir) => basename(trimSlash(dir))).join(", ") +
            ".",
        );
      if ((await canonical(targetDir)) === (await canonical(senderDir)))
        throw new Error("An agent can't message itself.");
      if (options.agentsFile === undefined)
        throw new Error("The agents list isn't configured on this host.");
      const mainSessionId = await mainSessionFor(options.agentsFile, targetDir);
      if (mainSessionId === undefined) throw new Error("That agent has no main conversation yet.");
      const message = "Sent by agent " + senderName + ".\n\n" + text;
      await ctx.session.prompt({ sessionID: mainSessionId, text: message, delivery: "queue" });
      return {
        content: [
          {
            type: "text",
            text: "Sent your message to " + basename(trimSlash(targetDir)) + ".",
          },
        ],
      };
    },
  };
  return [tool];
}
