// An agent's status is its main conversation's status.
import type { HostStore } from "../../core";
import type { StatusBucket } from "../../ui";
import type { AgentView } from "./types";

export function agentBucket(host: HostStore, agent: AgentView): StatusBucket {
  if (!host.connected()) return "unknown";
  if (!agent.mainSessionId) return "idle";
  return host.sessionStatusModel(agent.mainSessionId).bucket;
}

export function isNeedsYou(bucket: StatusBucket): boolean {
  return bucket === "needs_input" || bucket === "failed" || bucket === "attention" || bucket === "usage_limited";
}
