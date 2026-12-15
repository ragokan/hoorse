// Per-agent settings (INTERFACES.md §6): <instance config dir>/trustme-agents.json, keyed by
// agent folder. Read per call, so an edit applies without a reload.
import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { TrustmeToolsOptions } from "./options";

export interface AgentSettings {
  browser?: boolean;
  google?: { gmail?: boolean; calendar?: boolean };
  /** Other agents' folders this agent may message. */
  messageAgents?: string[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

async function canonical(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}

/** The settings for an agent folder. A missing or malformed file turns everything off. */
export async function readAgentSettings(
  options: TrustmeToolsOptions,
  directory: string,
): Promise<AgentSettings> {
  if (options.settingsFile === undefined) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(options.settingsFile, "utf8"));
  } catch {
    // Missing or unreadable settings keep every optional tool off.
    return {};
  }
  if (!isObject(parsed)) return {};
  const wanted = await canonical(directory);
  for (const [folder, value] of Object.entries(parsed)) {
    if ((await canonical(folder)) !== wanted) continue;
    if (!isObject(value)) return {};
    const google = isObject(value.google) ? value.google : undefined;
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
            },
          }),
      ...(messageAgents === undefined ? {} : { messageAgents }),
    };
  }
  return {};
}
