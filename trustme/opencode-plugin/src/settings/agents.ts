// Per-agent settings (INTERFACES.md §6, §9): <instance config dir>/trustme-agents.json's `agents`, keyed by agent
// folder (the entries the agents reader turns into OpenCode Agents). Read per call, so an edit applies without a reload.
import { isRecord } from "../record";
import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { TrustmeToolsOptions } from "./options";

export interface AgentSettings {
  browser?: boolean;
  /** `person`: whose Google account a turn no person started (an automation) uses. */
  google?: { gmail?: boolean; calendar?: boolean; person?: string };
  /** Other agents' folders this agent may message. */
  messageAgents?: string[];
}

async function canonical(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}

/** The settings file's entry for an agent folder; undefined when the folder is no agent or the file is unreadable. */
async function agentEntry(options: TrustmeToolsOptions, directory: string): Promise<unknown> {
  if (options.settingsFile === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(options.settingsFile, "utf8"));
  } catch {
    // Missing or unreadable settings: no folder is an agent, so every optional tool stays off.
    return undefined;
  }
  if (!isRecord(parsed) || !isRecord(parsed.agents)) return undefined;
  const wanted = await canonical(directory);
  for (const [folder, value] of Object.entries(parsed.agents))
    if ((await canonical(folder)) === wanted) return value;
  return undefined;
}

/** Whether a folder is one of the instance's agents (it has an entry in the settings file). */
export async function isAgentFolder(
  options: TrustmeToolsOptions,
  directory: string,
): Promise<boolean> {
  return (await agentEntry(options, directory)) !== undefined;
}

/** The settings for an agent folder. A missing or malformed file turns everything off. */
export async function readAgentSettings(
  options: TrustmeToolsOptions,
  directory: string,
): Promise<AgentSettings> {
  const value = await agentEntry(options, directory);
  if (!isRecord(value)) return {};
  const google = isRecord(value.google) ? value.google : undefined;
  const messageAgents = Array.isArray(value.messageAgents)
    ? value.messageAgents.filter((entry): entry is string => typeof entry === "string")
    : undefined;
  return {
    ...(typeof value.browser === "boolean" ? { browser: value.browser } : {}),
    ...(google === undefined
      ? {}
      : {
          google: {
            ...(typeof google.gmail === "boolean" ? { gmail: google.gmail } : {}),
            ...(typeof google.calendar === "boolean" ? { calendar: google.calendar } : {}),
            ...(typeof google.person === "string" && /^[a-z0-9-]{1,32}$/.test(google.person)
              ? { person: google.person }
              : {}),
          },
        }),
    ...(messageAgents === undefined ? {} : { messageAgents }),
  };
}
