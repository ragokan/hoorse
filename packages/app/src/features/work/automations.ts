// The Work card's Automations: what is scheduled for a session. Everything the host schedules is an OpenCode automation
// (an agent's timer or "wake me in 5 minutes", a cron, a subagent's watcher, the Claude quota resume), so the section reads the
// host's one list and keeps the entries that concern the session. Pure.
import { formatRunTime, type AutomationInfo } from "../../core/ext";

/** Whose it is: created by the session, by one of its subagents, or by another session (or none) and aimed at the session. */
export type AutomationOrigin = "own" | "subagent" | "elsewhere";

export interface WorkAutomation {
  automation: AutomationInfo;
  origin: AutomationOrigin;
  /** Its action prompts this session: when it fires, the session wakes. */
  wakes: boolean;
}

function prompts(automation: AutomationInfo, sessionId: string): boolean {
  return automation.action.type === "prompt" && automation.action.to.session === sessionId;
}

/** A finished one-off timer is history, not something scheduled: it leaves the card. A recurring one that ran out stays as Done. */
function finishedOneOff(automation: AutomationInfo): boolean {
  return automation.status === "done" && automation.trigger.type === "at";
}

/** Active ones with a next run come first, soonest first; the rest follow by state (active, paused, done), newest first. */
function bySchedule(a: WorkAutomation, b: WorkAutomation): number {
  const next = (item: WorkAutomation) => (item.automation.status === "active" ? item.automation.nextDueAt : undefined);
  const left = next(a);
  const right = next(b);
  if (left !== undefined && right !== undefined) return left - right;
  if (left !== undefined) return -1;
  if (right !== undefined) return 1;
  const rank = (item: WorkAutomation) => ["active", "paused", "done"].indexOf(item.automation.status);
  return rank(a) - rank(b) || b.automation.time.created - a.automation.time.created;
}

/**
 * The automations that concern `sessionId`, in the order the card lists them: the ones it created, the ones that prompt it
 * (wherever they were created) and the ones its subagents created, minus finished one-off timers. `descendants` lists the
 * session's subagents, grandchildren included; it is called at most once, and only when some automation has another creator.
 */
export function sessionAutomations(
  list: readonly AutomationInfo[],
  sessionId: string,
  descendants: () => ReadonlySet<string>,
): WorkAutomation[] {
  let subagents: ReadonlySet<string> | undefined;
  const out: WorkAutomation[] = [];
  for (const automation of list) {
    if (finishedOneOff(automation)) continue;
    const wakes = prompts(automation, sessionId);
    if (automation.sessionID === sessionId) out.push({ automation, origin: "own", wakes });
    else if (automation.sessionID !== undefined && (subagents ??= descendants()).has(automation.sessionID))
      out.push({ automation, origin: "subagent", wakes });
    else if (wakes) out.push({ automation, origin: "elsewhere", wakes });
  }
  return out.sort(bySchedule);
}

const timeFormatters = new Map<string, Intl.DateTimeFormat>();
const MAX_TIME_FORMATTERS = 16;

function formatter(kind: "day" | "time" | "weekday" | "date", timeZone: string): Intl.DateTimeFormat {
  const key = `${kind}:${timeZone}`;
  let found = timeFormatters.get(key);
  if (!found) {
    const clock = { hour: "numeric", minute: "2-digit" } as const;
    const options: Intl.DateTimeFormatOptions =
      kind === "day"
        ? { year: "numeric", month: "2-digit", day: "2-digit" }
        : kind === "time"
          ? clock
          : kind === "weekday"
            ? { weekday: "short", ...clock }
            : { month: "short", day: "numeric", ...clock };
    found = new Intl.DateTimeFormat(kind === "day" ? "en-CA" : undefined, { ...options, timeZone });
    if (timeFormatters.size >= MAX_TIME_FORMATTERS) timeFormatters.delete(timeFormatters.keys().next().value!);
    timeFormatters.set(key, found);
  }
  return found;
}

const DAY_MS = 86_400_000;

/**
 * A run time in the automation's zone, short: the clock time on the day of `now` ("2:35 PM"), the weekday and time within the
 * next six days ("Fri 3:00 AM"), else the date and time ("Dec 24, 9:00 AM").
 */
export function shortRunTime(value: number, timeZone: string, now: number): string {
  try {
    if (formatter("day", timeZone).format(value) === formatter("day", timeZone).format(now)) return formatter("time", timeZone).format(value);
    return formatter(value - now > 0 && value - now < 6 * DAY_MS ? "weekday" : "date", timeZone).format(value);
  } catch {
    // A zone NSH doesn't carry: the full run time, which falls back to the ISO instant.
    return formatRunTime(value, timeZone);
  }
}

/** The trigger in a few words: "every 5 min", "at 2:35 PM", "cron 0 9 * * 1-5", "on <event>". */
export function shortTrigger(automation: AutomationInfo, now: number): string {
  const { trigger, tz } = automation;
  switch (trigger.type) {
    case "at": {
      // The resolved instant when OpenCode has one (a paused timer has none); else the instant the text names, else the text.
      const instant = automation.nextDueAt ?? (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trigger.at) ? Date.parse(trigger.at) : NaN);
      return `at ${Number.isFinite(instant) ? shortRunTime(instant, tz, now) : trigger.at}`;
    }
    case "every":
      return `every ${trigger.every.replace(/\b(\d+)\s*minutes?\b/i, "$1 min").replace(/\b(\d+)\s*seconds?\b/i, "$1 sec")}`;
    case "cron":
      return `cron ${trigger.cron}`;
    case "event":
      return `on ${trigger.event}`;
  }
}

/** The row's second line: the trigger, and when it runs next while it is active ("every 5 min · next 2:35 PM"). */
export function whenLine(automation: AutomationInfo, now: number): string {
  const parts = [shortTrigger(automation, now)];
  // A one-off timer's trigger already says when.
  if (automation.status === "active" && automation.nextDueAt !== undefined && automation.trigger.type !== "at")
    parts.push(`next ${shortRunTime(automation.nextDueAt, automation.tz, now)}`);
  return parts.join(" · ");
}
