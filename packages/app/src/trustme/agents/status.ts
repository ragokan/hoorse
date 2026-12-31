// An agent's status is its main conversation's status, read with what the daemon counts for the caller.
import type { HostStore } from "../../core";
import { STATUS_PRESENTATION, type StatusBucket } from "../../ui";
import type { AgentView } from "./types";

export type AgentGroup = "needs" | "review" | "progress" | "available";

/** The sidebar's groups, in order: what waits on a person first. */
export const AGENT_GROUPS: readonly { id: AgentGroup; label: string }[] = [
  { id: "needs", label: "Needs you" },
  { id: "review", label: "Ready" },
  { id: "progress", label: "Working" },
  { id: "available", label: "Resting" },
];

export function agentBucket(host: HostStore, agent: AgentView): StatusBucket {
  if (!host.connected()) return "unknown";
  if (!agent.mainSessionId) return "idle";
  return host.sessionStatusModel(agent.mainSessionId).bucket;
}

/** A turn is running: the daemon says so, or the live session status does (it is the faster of the two). */
export function agentRunning(host: HostStore, agent: AgentView): boolean {
  return agent.activity.running || agentBucket(host, agent) === "running";
}

/** Questions and permission requests waiting: the daemon's count, at least 1 while the live status asks for input. */
export function agentNeedsCount(host: HostStore, agent: AgentView): number {
  const bucket = agentBucket(host, agent);
  const live = bucket === "needs_input" || bucket === "failed" || bucket === "usage_limited" ? 1 : 0;
  return Math.max(agent.activity.needsYou, live);
}

/**
 * The one state an agent shows, in every place that shows it: what waits on a person first, then its running turn, then a
 * finished reply. A conversation the host lists nothing for is Idle; Unknown is a host that is away.
 */
export function agentState(host: HostStore, agent: AgentView): StatusBucket {
  if (agent.activity.needsYou > 0) return "needs_input";
  const live = agentBucket(host, agent);
  if (agentNeedsCount(host, agent) > 0 || live === "waiting") return live;
  if (agentRunning(host, agent)) return "running";
  if (agent.activity.unread > 0) return "attention";
  return live === "unknown" && host.connected() ? "idle" : live;
}

const WORDS: Partial<Record<StatusBucket, string>> = { needs_input: "Needs you", attention: "Ready", failed: "Something went wrong", idle: "Resting" };

/** A state in Trustme's words. */
export function agentStateLabel(state: StatusBucket): string {
  return WORDS[state] ?? STATUS_PRESENTATION[state].label;
}

/** The group an agent sits in. */
export function agentGroup(host: HostStore, agent: AgentView): AgentGroup {
  if (agentNeedsCount(host, agent) > 0) return "needs";
  if (agentRunning(host, agent)) return "progress";
  if (agent.activity.unread > 0 || agentBucket(host, agent) === "attention") return "review";
  return "available";
}
