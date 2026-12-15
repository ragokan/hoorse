// Uses the numbers and dates of ../format.
import { formatNumber, formatPercent, formatTimeOfDay, shortMonthDay, shortWeekday } from "../format";
import type { UsagePreferences } from "./preferences";

// Only the floor: cc-proxy reports Claude overage above 100%, which the figure keeps and the bar clamps.
function clampPct(value: number): number {
  return Math.max(0, value);
}

function formatPct(value: number): string {
  return formatPercent(clampPct(value));
}

/** A localized percentage that says whether it is used or remaining. */
export function formatDisplayPct(value: number, displayAs: UsagePreferences["displayAs"]): string {
  const percentage = formatPct(value);
  return displayAs === "used" ? `${percentage} used` : `${percentage} left`;
}

type DurationUnit = "minutes" | "hours" | "days";
interface DurationPart {
  unit: DurationUnit;
  count: number;
}
/** Two units, floored, so a countdown keeps moving: "2d 23h", "4h 59m", "37m". */
type RelativeDuration = { kind: "now" } | { kind: "remaining"; parts: DurationPart[] };

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function formatCount(value: number): string {
  return formatNumber(value);
}

function relativeDuration(timestamp: number | string, now: number): RelativeDuration | null {
  const diffMs = new Date(timestamp).getTime() - now;
  if (!Number.isFinite(diffMs)) return null;
  if (diffMs <= 0) return { kind: "now" };
  const days = Math.floor(diffMs / DAY_MS);
  const hours = Math.floor((diffMs % DAY_MS) / HOUR_MS);
  const minutes = Math.floor((diffMs % HOUR_MS) / MINUTE_MS);
  if (days > 0) return remaining({ unit: "days", count: days }, { unit: "hours", count: hours });
  if (hours > 0)
    return remaining({ unit: "hours", count: hours }, { unit: "minutes", count: minutes });
  return remaining({ unit: "minutes", count: minutes });
}

/** The major unit, plus the minor one unless it is zero. */
function remaining(major: DurationPart, minor?: DurationPart): RelativeDuration {
  return { kind: "remaining", parts: minor && minor.count > 0 ? [major, minor] : [major] };
}

const durationSuffixes: Record<DurationUnit, string> = { minutes: "m", hours: "h", days: "d" };

function formatDurationPart(part: DurationPart): string {
  return `${formatCount(part.count)}${durationSuffixes[part.unit]}`;
}

function formatRelativeDuration(
  duration: Extract<RelativeDuration, { kind: "remaining" }>,
): string {
  const [first, second] = duration.parts.map((part) => formatDurationPart(part));
  return second ? `${first} ${second}` : first;
}

export function formatResetLabel(
  timestamp: number | string | null | undefined,
  retained = false,
  now = Date.now(),
): string | null {
  if (timestamp === null || timestamp === undefined) return null;
  const rel = relativeDuration(timestamp, now);
  if (!rel) return null;
  if (rel.kind === "now" && retained) return "Reset time passed";
  if (rel.kind === "now") return "resetting now";
  return `resets in ${formatRelativeDuration(rel)}`;
}

/**
 * When a window resets on the clock: "3:00 PM" within a day, "Fri 3:00 PM" within a week,
 * "Oct 31, 3:00 PM" after that. Names follow the app language; 12/24h follows the device.
 * Nothing for a time that has passed, where the countdown already says so.
 */
export function formatResetTime(
  timestamp: number | string | null | undefined,
  now = Date.now(),
): string | null {
  if (timestamp === null || timestamp === undefined) return null;
  const at = new Date(timestamp);
  const diffMs = at.getTime() - now;
  if (!Number.isFinite(diffMs) || diffMs <= 0) return null;
  const time = formatTimeOfDay(at);
  if (diffMs < DAY_MS) return time;
  if (diffMs < 7 * DAY_MS) {
    const weekday = shortWeekday(at);
    return `${weekday} ${time}`;
  }
  const date = shortMonthDay(at);
  return `${date}, ${time}`;
}

export function formatAgo(
  timestamp: number | string | null | undefined,
  now = Date.now(),
): string | null {
  if (timestamp === null || timestamp === undefined) return null;
  const diffMs = now - new Date(timestamp).getTime();
  if (!Number.isFinite(diffMs)) return null;
  if (diffMs < 60_000) return "just now";
  const diffMinutes = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMinutes / 60);
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays > 0) {
    return `${formatCount(diffDays)}d ago`;
  }
  if (diffHours > 0) {
    return `${formatCount(diffHours)}h ago`;
  }
  return `${formatCount(diffMinutes)}m ago`;
}

/** A credit amount as the app's language writes it: "12,345". */
export function formatAmount(value: number): string {
  return formatNumber(value, 2);
}
