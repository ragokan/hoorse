// The Trustme daemon RPCs (INTERFACES.md §2-§4) over the app's existing plugin RPC tunnel. The daemon answers
// `trustme.*` requests with the result under `payload`; a host that answers with the payload directly is accepted too.
import type { OpenCodeApi } from "../../core";
import type { PeopleListPayload } from "../people/types";
import { parsePersonView } from "../people/types";
import { parseAgentView, type AgentView, type ShareAgentInput } from "./types";

function unwrapPayload<T>(value: unknown): T {
  if (value && typeof value === "object" && !Array.isArray(value) && "payload" in value) {
    return (value as { payload: T }).payload;
  }
  return value as T;
}

async function rpc<T>(api: OpenCodeApi, method: string, input: unknown, signal?: AbortSignal): Promise<T> {
  const reply = await api.rpc<unknown>(method, input, undefined, signal);
  return unwrapPayload<T>(reply);
}

export async function readAgentsList(api: OpenCodeApi, signal?: AbortSignal): Promise<AgentView[]> {
  const reply = await rpc<{ agents?: unknown } | unknown>(api, "trustme.agents.list", {}, signal);
  const rows = Array.isArray(reply) ? reply : reply && typeof reply === "object" ? (reply as { agents?: unknown }).agents : undefined;
  if (!Array.isArray(rows)) throw new Error("The Trustme daemon returned an unexpected agent list.");
  const agents: AgentView[] = [];
  for (const row of rows) {
    const agent = parseAgentView(row);
    if (agent) agents.push(agent);
  }
  return agents;
}

export async function readPeopleList(api: OpenCodeApi, signal?: AbortSignal): Promise<PeopleListPayload> {
  const reply = await rpc<{ me?: unknown; people?: unknown }>(api, "trustme.people.list", {}, signal);
  if (!reply || typeof reply !== "object" || !Array.isArray(reply.people)) {
    throw new Error("The Trustme daemon returned an unexpected people list.");
  }
  const people = [];
  for (const row of reply.people) {
    const person = parsePersonView(row);
    if (person) people.push(person);
  }
  return { me: typeof reply.me === "string" ? reply.me : "", people };
}

export async function shareAgent(api: OpenCodeApi, input: ShareAgentInput): Promise<AgentView> {
  const reply = await rpc<{ agent?: unknown }>(api, "trustme.agent.share", input);
  const agent = parseAgentView(reply && typeof reply === "object" ? (reply as { agent?: unknown }).agent : reply);
  if (!agent) throw new Error("The Trustme daemon returned an unexpected agent.");
  return agent;
}

export async function openAgentMain(api: OpenCodeApi, directory: string): Promise<string> {
  const reply = await rpc<{ sessionId?: unknown }>(api, "trustme.agent.main", { directory });
  const sessionId = reply && typeof reply === "object" ? reply.sessionId : undefined;
  if (typeof sessionId !== "string" || !sessionId) throw new Error("The Trustme daemon did not return the agent's conversation.");
  return sessionId;
}

/** `trustme.agent.read`: marks the agent's main conversation read for the caller. */
export async function markAgentRead(api: OpenCodeApi, directory: string): Promise<void> {
  const reply = await rpc<{ ok?: unknown }>(api, "trustme.agent.read", { directory });
  if (!reply || typeof reply !== "object" || reply.ok !== true) throw new Error("The Trustme daemon did not mark the agent read.");
}
