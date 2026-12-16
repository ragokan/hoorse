// A run time is written in the automation's zone.
import type { AutomationInfo } from "@opencode/client";

export function describeCron(expression: string, tz: string): string | null {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minute, hour, day, month, weekday] = parts;
  if (day !== "*" || month !== "*") return null;
  if (minute === "*" && hour === "*" && weekday === "*") return "Every minute";
  if (!/^\d+$/.test(minute!) || Number(minute) > 59) return null;
  const mm = String(Number(minute)).padStart(2, "0");
  if (hour === "*" && weekday === "*") {
    return Number(minute) === 0 ? "Every hour" : `Every hour at :${mm}`;
  }
  if (!/^\d+$/.test(hour!) || Number(hour) > 23) return null;
  const time = `${String(Number(hour)).padStart(2, "0")}:${mm} ${tz}`;
  if (weekday === "*") return `Daily at ${time}`;
  if (weekday === "1-5") return `Weekdays at ${time}`;
  if (weekday === "0,6" || weekday === "6,0") return `Weekends at ${time}`;
  const days: Record<string, string> = {
    "0": "Sundays",
    "1": "Mondays",
    "2": "Tuesdays",
    "3": "Wednesdays",
    "4": "Thursdays",
    "5": "Fridays",
    "6": "Saturdays",
    "7": "Sundays",
  };
  return days[weekday!] ? `${days[weekday!]} at ${time}` : null;
}

export function describeTrigger(trigger: AutomationInfo["trigger"], tz: string): string {
  switch (trigger.type) {
    case "at": {
      // Native stores a resolved instant (with Z or an offset) or a wall-clock time in `tz`.
      const instant = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trigger.at) ? Date.parse(trigger.at) : NaN;
      return `Once at ${Number.isFinite(instant) ? formatRunTime(instant, tz) : trigger.at}`;
    }
    case "every":
      return `Every ${trigger.every}`;
    case "cron":
      return describeCron(trigger.cron, tz) ?? `Cron: ${trigger.cron}`;
    case "event":
      return `Event: ${trigger.server} / ${trigger.event}`;
  }
}

export const statusLabels = { active: "Active", paused: "Paused", done: "Done" } satisfies Record<
  AutomationInfo["status"],
  string
>;

export const outcomeLabels = {
  fired: "Fired",
  late: "Late",
  skipped: "Skipped",
  disabled: "Disabled",
  failed: "Failed",
  expired: "Expired",
} satisfies Record<NonNullable<AutomationInfo["lastOutcome"]>, string>;

export function describeAction(
  { action, sessionID }: AutomationInfo,
  sessionTitle?: string,
): string {
  if (action.type === "code") return "Code Mode";
  if (action.type === "shell") return "Shell command";
  if (action.to.subagent !== undefined) return `Prompt a new ${action.to.subagent} subagent`;
  if (action.to.session === sessionID) return "Prompt the creating session";
  return `Prompt ${sessionTitle || action.to.session}`;
}

const runTimeFormatters = new Map<string, Intl.DateTimeFormat>();
const MAX_RUN_TIME_FORMATTERS = 16;

function runTimeFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = runTimeFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
      timeZone,
      timeZoneName: "short",
    });
    if (runTimeFormatters.size >= MAX_RUN_TIME_FORMATTERS) {
      const oldest = runTimeFormatters.keys().next().value;
      if (oldest !== undefined) runTimeFormatters.delete(oldest);
    }
    runTimeFormatters.set(timeZone, formatter);
  }
  return formatter;
}

export function formatRunTime(value: number, timeZone: string): string {
  try {
    return runTimeFormatter(timeZone).format(value);
  } catch {
    // A zone NSH doesn't carry (nsh.json has no `timeZones`) or a time out of range: the ISO instant, as the app does when Intl refuses one.
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : String(value);
  }
}

export function latestRunChild(automation: AutomationInfo): string | undefined {
  if (!automation.runCount) return;
  const id = `ses_${automation.id}_${automation.runCount}`;
  const { action, lastOutput } = automation;
  if (
    (action.type === "prompt" && action.to.subagent !== undefined) ||
    (action.type === "code" && lastOutput?.split("\n", 1)[0] === `Started subagent ${id}`)
  )
    return id;
}
