// Opens an agent's main conversation: `trustme.agent.main` returns it, creating it on the agent's first open.
import { navigate } from "../../app";
import type { HostStore } from "../../core";
import { trustmeAgents } from "../agents/store";
import type { DashboardAgent } from "./agents";

export async function openDashboardAgent(host: HostStore, agent: Pick<DashboardAgent, "directory">): Promise<string> {
  const sessionId = await trustmeAgents(host).main(agent.directory);
  navigate({ kind: "session", hostId: host.id, sessionId });
  return sessionId;
}
