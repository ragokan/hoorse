// An agent's status is its main conversation's status, read with what the daemon counts for the caller.
import type { HostStore } from "../../core";
import type { StatusBucket } from "../../ui";
import type { AgentView } from "./types";

export type AgentGroup = "needs" | "review" | "progress" | "available";

/** The sidebar's groups, in order: what waits on a person first. */
export const AGENT_GROUPS: readonly { id: AgentGroup; label: string }[] = [
  { id: "needs", label: "Needs you" },
  { id: "review", label: "Ready to review" },
  { id: "progress", label: "In progress" },
  { id: "available", label: "Available" },
];

export function agentBucket(host: HostStore, agent: AgentView): StatusBucket {
  if (!host.connected()) return "unknown";
  if (!agent.mainSessionId) return "idle";
  return host.sessionStatusModel(agent.mainSessionId).bucket;
}

export function isNeedsYou(bucket: StatusBucket): boolean {
  return bucket === "needs_input" || bucket === "failed" || bucket === "attention" || bucket === "usage_limited";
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

/** The group an agent sits in. */
export function agentGroup(host: HostStore, agent: AgentView): AgentGroup {
  if (agentNeedsCount(host, agent) > 0) return "needs";
  if (agentRunning(host, agent)) return "progress";
  if (agent.activity.unread > 0 || agentBucket(host, agent) === "attention") return "review";
  return "available";
}
