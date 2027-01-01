// The agents' and people's calls (docs/trustme.md). Each reply is checked, since the server may be older or newer.
import type { AgentView } from "@hoorse/protocol/trustme/views";
import type { OpenCodeApi } from "../../core";
import { parsePersonView, type PeopleListPayload } from "../people/types";
import { rowsOf, trustmeRpc } from "../rpc";
import { parseAgentView, type ShareAgentInput } from "./types";

/**
 * The agents the caller sees. The list is read again on every change, so the app names the pictures it already has, in
 * `held`, and the daemon sends only the others. A daemon before 0.1.11 names none and sends them all.
 */
export async function readAgentsList(api: OpenCodeApi, held: readonly AgentView[] = [], signal?: AbortSignal): Promise<AgentView[]> {
  const pictures = new Map(held.flatMap(({ icon }) => (icon?.picture && icon.override ? [[icon.picture, icon.override] as const] : [])));
  const agents = rowsOf(await trustmeRpc(api, "trustme.agents.list", { pictures: [...pictures.keys()] }, signal), "agents", parseAgentView);
  return agents.map((agent) => {
    const known = agent.icon?.picture && !agent.icon.override ? pictures.get(agent.icon.picture) : undefined;
    return known ? { ...agent, icon: { ...agent.icon, override: known } } : agent;
  });
}

export async function readPeopleList(api: OpenCodeApi, signal?: AbortSignal): Promise<PeopleListPayload> {
  const reply = await trustmeRpc(api, "trustme.people.list", {}, signal);
  return { me: typeof reply.me === "string" ? reply.me : "", people: rowsOf(reply, "people", parsePersonView) };
}

/** Owner only: who the agent is shared with. */
export async function shareAgent(api: OpenCodeApi, input: ShareAgentInput): Promise<AgentView> {
  return agentFrom(await trustmeRpc(api, "trustme.agent.share", input));
}

/** The one agent a reply carries. */
export function agentFrom(reply: Record<string, unknown>): AgentView {
  const agent = parseAgentView(reply.agent);
  if (!agent) throw new Error("The Trustme daemon returned an unexpected helper.");
  return agent;
}

export async function openAgentMain(api: OpenCodeApi, directory: string): Promise<string> {
  const { sessionId } = await trustmeRpc(api, "trustme.agent.main", { directory });
  if (typeof sessionId !== "string" || !sessionId) throw new Error("The Trustme daemon did not return the helper's chat.");
  return sessionId;
}

/** Marks the agent's main conversation read for the caller. */
export async function markAgentRead(api: OpenCodeApi, directory: string): Promise<void> {
  const { ok } = await trustmeRpc(api, "trustme.agent.read", { directory });
  if (ok !== true) throw new Error("The Trustme daemon did not mark the helper read.");
}
