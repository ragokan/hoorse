// Opens an agent's main conversation: `trustme.agent.main` creates it on first open.
import { navigate } from "../../app";
import type { HostStore } from "../../core";
import { trustmeAgents } from "./store";
import type { AgentView } from "./types";

export async function openAgentSession(host: HostStore, agent: AgentView): Promise<string> {
  // Always ask the daemon: it returns the current main conversation, creating or recreating it if archived.
  const sessionId = await trustmeAgents(host).main(agent.directory);
  navigate({ kind: "session", hostId: host.id, sessionId });
  return sessionId;
}
