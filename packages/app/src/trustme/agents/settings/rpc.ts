// The agent settings, creation, archive and delete calls.
import type { AgentSettingsView, AgentView } from "@hoorse/protocol/trustme/views";
import type { HostStore, OpenCodeApi } from "../../../core";
import { trustmeRpc } from "../../rpc";
import { agentFrom } from "../rpc";
import { trustmeAgents } from "../store";
import { parseAgentSettings, type CreateAgentInput, type UpdateAgentInput } from "./types";

function settingsFrom(reply: Record<string, unknown>): AgentSettingsView {
  const settings = parseAgentSettings(reply.settings);
  if (!settings) throw new Error("The Trustme daemon returned unexpected helper settings.");
  return settings;
}

export async function readAgentSettings(api: OpenCodeApi, directory: string): Promise<AgentSettingsView> {
  return settingsFrom(await trustmeRpc(api, "trustme.agent.settings", { directory }));
}

export async function writeAgentSettings(api: OpenCodeApi, input: UpdateAgentInput): Promise<AgentSettingsView> {
  return settingsFrom(await trustmeRpc(api, "trustme.agent.update", input));
}

export async function createAgent(api: OpenCodeApi, input: CreateAgentInput): Promise<AgentView> {
  return agentFrom(await trustmeRpc(api, "trustme.agent.create", input));
}

/** Owner only: archives the agent, or restores it. */
export async function archiveAgent(api: OpenCodeApi, directory: string, archived: boolean): Promise<void> {
  await trustmeRpc(api, "trustme.agent.archive", { directory, archived });
}

/** Owner only: deletes the agent for everyone, with its chats and memories (the daemon keeps them in its trash). */
export async function deleteAgent(api: OpenCodeApi, directory: string): Promise<void> {
  await trustmeRpc(api, "trustme.agent.delete", { directory });
}

/** The daemon announces a change with `trustme.agents.changed`; after our own write, read the list at once. */
export function refreshAgents(host: HostStore): Promise<void> {
  return trustmeAgents(host).refresh();
}
