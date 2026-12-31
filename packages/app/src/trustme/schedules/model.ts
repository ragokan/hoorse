// The Schedules: the OI automations of the caller's visible agents (the daemon lists the agents; the host's automations
// are filtered to their folders), when each runs next, and what ran today.
import { compareText } from "../../core/collate";
import { describeTrigger, latestRunChild, outcomeLabels, type AutomationInfo } from "../../core/ext";
import { formatTimeOfDay } from "../../core";
import { sameDirectory, type AgentView } from "../agents/types";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The visible agent a schedule runs in, or undefined (a folder the caller can't see). */
export function agentOfSchedule(
  automation: AutomationInfo,
  agents: readonly AgentView[],
): AgentView | undefined {
  return agents.find((agent) => sameDirectory(agent.directory, automation.directory));
}

/** Active first, soonest next run first; then paused ones by name. Schedules that have ended are left out. */
export function schedulesFor(
  automations: readonly AutomationInfo[],
  agents: readonly AgentView[],
): AutomationInfo[] {
  return automations
    .filter((automation) => automation.status !== "done" && agentOfSchedule(automation, agents) !== undefined)
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === "active" ? -1 : 1;
      if (a.status === "active")
        return (a.nextDueAt ?? Number.MAX_SAFE_INTEGER) - (b.nextDueAt ?? Number.MAX_SAFE_INTEGER);
      return compareText(a.name, b.name);
    });
}

function sameLocalDay(a: number, b: number): boolean {
  const left = new Date(a);
  const right = new Date(b);
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

/** Schedules of visible agents that ran today (local time), most recent first. */
export function todayRuns(
  automations: readonly AutomationInfo[],
  agents: readonly AgentView[],
  now: number,
): AutomationInfo[] {
  return automations
    .filter((automation) => typeof automation.lastRunAt === "number" && sameLocalDay(automation.lastRunAt, now))
    .filter((automation) => agentOfSchedule(automation, agents) !== undefined)
    .sort((a, b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0));
}

/** The conversation a run wrote into: its subagent, the prompt's target, or the agent's main conversation. */
export function runSessionId(automation: AutomationInfo, agent: AgentView | undefined): string | undefined {
  const child = latestRunChild(automation);
  if (child) return child;
  const { action } = automation;
  if (action.type === "prompt" && action.to.session) return action.to.session;
  return agent?.mainSessionId;
}

/** A run's result: the first line of its output, after its outcome when it did not just run. */
export function runResult(automation: AutomationInfo): string {
  const line = automation.lastOutput?.split("\n", 1)[0]?.trim();
  if (!automation.lastOutcome || automation.lastOutcome === "fired") return line || "Ran";
  const outcome = outcomeLabels[automation.lastOutcome];
  return line ? outcome + " · " + line : outcome;
}

/** "18:00" today, "Tmrw 08:00", then "Sun 09:00" within a week, else "Jan 12". */
export function nextRunLabel(at: number | undefined, now: number): string {
  if (at === undefined) return "";
  if (sameLocalDay(at, now)) return formatTimeOfDay(at);
  if (sameLocalDay(at, now + DAY_MS)) return "Tmrw " + formatTimeOfDay(at);
  const day = new Date(at);
  if (at - now < 6 * DAY_MS) return day.toLocaleDateString("en", { weekday: "short" }) + " " + formatTimeOfDay(at);
  return day.toLocaleDateString("en", { month: "short", day: "numeric" });
}

/** "Due now", "in 5m", "in 5h" or "in 3d" for a next-run time. */
export function dueLabel(at: number, now: number): string {
  const diff = at - now;
  if (diff <= 0) return "Due now";
  if (diff < HOUR_MS) return "in " + Math.max(1, Math.round(diff / MINUTE_MS)) + "m";
  if (diff < DAY_MS) return "in " + Math.max(1, Math.round(diff / HOUR_MS)) + "h";
  return "in " + Math.max(1, Math.round(diff / DAY_MS)) + "d";
}

/** The schedule's row line: when it runs (or that it is paused), in its own zone. */
export function scheduleWhen(automation: AutomationInfo, now: number): string {
  if (automation.status === "paused") return describeTrigger(automation.trigger, automation.tz);
  return (
    describeTrigger(automation.trigger, automation.tz) +
    (automation.nextDueAt !== undefined ? " · " + dueLabel(automation.nextDueAt, now) : "")
  );
}
