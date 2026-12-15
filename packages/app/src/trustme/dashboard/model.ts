// Plain derivations for the Dashboard: who needs you, what runs next, what ran today, and the due label.
import type { HostStore } from "../../core";
import type { AutomationInfo } from "../../core/ext";
import { isNeedsYou } from "../agents/status";
import type { AgentView } from "../agents/types";
import { agentBucket } from "../agents/status";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Agents whose main conversation is waiting on a person, failed, needs review, or hit a usage limit. */
export function needsYouAgents(host: HostStore, agents: readonly AgentView[]): AgentView[] {
  return agents.filter((agent) => !!agent.mainSessionId && isNeedsYou(agentBucket(host, agent)));
}

/** Active automations with a next run, soonest first. */
export function comingUp(automations: readonly AutomationInfo[]): AutomationInfo[] {
  return automations
    .filter((automation) => automation.status === "active" && typeof automation.nextDueAt === "number")
    .sort((a, b) => (a.nextDueAt ?? 0) - (b.nextDueAt ?? 0));
}

function sameLocalDay(a: number, b: number): boolean {
  const left = new Date(a);
  const right = new Date(b);
  return left.getFullYear() === right.getFullYear() && left.getMonth() === right.getMonth() && left.getDate() === right.getDate();
}

/** Automations that ran today (local time), most recent first. */
export function todayRuns(automations: readonly AutomationInfo[], now: number): AutomationInfo[] {
  return automations
    .filter((automation) => typeof automation.lastRunAt === "number" && sameLocalDay(automation.lastRunAt, now))
    .sort((a, b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0));
}

/** "Due now", "in 5m", "in 5h" or "in 3d" for a next-run time. */
export function dueLabel(at: number, now: number): string {
  const diff = at - now;
  if (diff <= 0) return "Due now";
  if (diff < HOUR_MS) return `in ${Math.max(1, Math.round(diff / MINUTE_MS))}m`;
  if (diff < DAY_MS) return `in ${Math.max(1, Math.round(diff / HOUR_MS))}h`;
  return `in ${Math.max(1, Math.round(diff / DAY_MS))}d`;
}
