// The agent settings, creation, sharing, archive and delete RPCs over the app's plugin RPC tunnel (the daemon answers with
// the result under `payload`; a host that answers with the result directly is accepted too).
import type { HostStore, OpenCodeApi } from "../../../core";
import { parseAgentView, type AgentView } from "../types";
import { trustmeAgents } from "../store";
import {
  parseAgentSettings,
  type AgentSettings,
  type CreateAgentInput,
  type UpdateAgentInput,
} from "./types";

async function call<T>(api: OpenCodeApi, method: string, input: unknown): Promise<T> {
  const reply = await api.rpc<unknown>(method, input);
  if (reply && typeof reply === "object" && !Array.isArray(reply) && "payload" in reply) return (reply as { payload: T }).payload;
  return reply as T;
}

function settingsFrom(reply: unknown): AgentSettings {
  const settings = parseAgentSettings(reply && typeof reply === "object" ? (reply as { settings?: unknown }).settings : undefined);
  if (!settings) throw new Error("The Trustme daemon returned unexpected helper settings.");
  return settings;
}

export async function readAgentSettings(api: OpenCodeApi, directory: string): Promise<AgentSettings> {
  return settingsFrom(await call(api, "trustme.agent.settings", { directory }));
}

export async function writeAgentSettings(api: OpenCodeApi, input: UpdateAgentInput): Promise<AgentSettings> {
  return settingsFrom(await call(api, "trustme.agent.update", input));
}

export async function createAgent(api: OpenCodeApi, input: CreateAgentInput): Promise<AgentView> {
  const reply = await call<{ agent?: unknown }>(api, "trustme.agent.create", input);
  const agent = parseAgentView(reply && typeof reply === "object" ? reply.agent : undefined);
  if (!agent) throw new Error("The Trustme daemon returned an unexpected helper.");
  return agent;
}

export async function archiveAgent(api: OpenCodeApi, directory: string, archived: boolean): Promise<void> {
  await call(api, "trustme.agent.archive", { directory, archived });
}

/** Owner only: deletes the agent for everyone, with its chats and memories (the daemon keeps them in its trash). */
export async function deleteAgent(api: OpenCodeApi, directory: string): Promise<void> {
  await call(api, "trustme.agent.delete", { directory });
}

/** Owner only: who the agent is shared with (the daemon refuses anyone else). */
export async function shareWith(api: OpenCodeApi, directory: string, sharedWith: string[]): Promise<void> {
  await call(api, "trustme.agent.share", { directory, sharedWith });
}

/** The agents list refetches on the daemon's `trustme.agents.changed`; after our own write, refetch at once. */
export function refreshAgents(host: HostStore): Promise<void> {
  return trustmeAgents(host).refresh();
}