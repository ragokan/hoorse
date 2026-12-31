// Opens an agent's main conversation (`trustme.agent.main` creates it on first open), or the chat that waits for an answer.
import { navigate } from "../../app";
import type { HostStore } from "../../core";
import { trustmeAgents } from "./store";
import type { AgentView } from "./types";
import type { InboxItem } from "../inbox/model";

/** The chat a session belongs to: itself, or the one its subagent works for, whose dock shows the subagent's requests. */
export function chatOf(host: HostStore, sessionId: string): string {
  let id = sessionId;
  for (let depth = 0; depth < 8; depth++) id = host.session(id)?.parentID ?? id;
  return id;
}

/** Opens the chat that shows the agent's request or question, an extra chat too; else its main conversation. */
export async function openWaiting(host: HostStore, agent: AgentView, item: InboxItem | undefined): Promise<void> {
  const sessionId = item?.kind === "approval" ? item.request.sessionID : item?.kind === "question" ? item.form.sessionID : undefined;
  if (sessionId) navigate({ kind: "session", hostId: host.id, sessionId: chatOf(host, sessionId) });
  else await openAgentSession(host, agent);
}

export async function openAgentSession(host: HostStore, agent: AgentView): Promise<string> {
  // Away from the host the device opens the conversation it already knows. Online, ask the daemon: it returns the
  // current main conversation, creating or recreating it if archived.
  const sessionId = !host.connected() && agent.mainSessionId ? agent.mainSessionId : await trustmeAgents(host).main(agent.directory);
  navigate({ kind: "session", hostId: host.id, sessionId });
  return sessionId;
}
