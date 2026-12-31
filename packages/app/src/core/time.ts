import { signal } from "nsh";

/**
 * How often a relative label can change, which is all a caller needs to know to keep it honest.
 * `static` means it never will again.
 */
export type RelativeTimeResolution = "minute" | "hour" | "day" | "static";

export interface RelativeTimeLabel {
  label: string;
  resolution: RelativeTimeResolution;
}

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
/** Past a week the elapsed count stops meaning anything; the date itself is more use. */
const ABSOLUTE_AFTER_MS = 7 * DAY_MS;

type Age =
  | { kind: "now"; resolution: "minute" }
  | { kind: "elapsed"; value: string; resolution: Exclude<RelativeTimeResolution, "static"> }
  | { kind: "date"; value: string; resolution: "static" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SHORT_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function describeAge(date: Date, now: Date): Age {
  const elapsedMs = now.getTime() - date.getTime();
  if (elapsedMs < MINUTE_MS) return { kind: "now", resolution: "minute" };
  if (elapsedMs < HOUR_MS)
    return { kind: "elapsed", value: `${Math.floor(elapsedMs / MINUTE_MS)}m`, resolution: "minute" };
  if (elapsedMs < DAY_MS)
    return { kind: "elapsed", value: `${Math.floor(elapsedMs / HOUR_MS)}h`, resolution: "hour" };
  if (elapsedMs < ABSOLUTE_AFTER_MS)
    return { kind: "elapsed", value: `${Math.floor(elapsedMs / DAY_MS)}d`, resolution: "day" };
  // The app uses toLocaleDateString("en-US", { month: "short" }); spelled out so QuickJS's Intl
  // support cannot change it.
  const month = MONTHS[date.getMonth()]!;
  return { kind: "date", value: `${month} ${date.getDate()}`, resolution: "static" };
}

/** "just now", "5m ago", "2h ago", "3d ago", "Jan 15". */
export function describeTimeAgo(date: Date | number, now: Date | number = Date.now()): RelativeTimeLabel {
  const age = describeAge(toDate(date), toDate(now));
  if (age.kind === "now") return { label: "just now", resolution: age.resolution };
  if (age.kind === "elapsed") return { label: `${age.value} ago`, resolution: age.resolution };
  return { label: age.value, resolution: age.resolution };
}

/** "now", "5m", "2h", "3d", "Jan 15": for dense lists such as sidebar rows. */
export function describeCompactTimeAgo(
  date: Date | number,
  now: Date | number = Date.now(),
): RelativeTimeLabel {
  const age = describeAge(toDate(date), toDate(now));
  if (age.kind === "now") return { label: "now", resolution: age.resolution };
  return { label: age.value, resolution: age.resolution };
}

function toDate(value: Date | number) {
  return typeof value === "number" ? new Date(value) : value;
}

function localCalendarDaysBetween(earlier: Date, later: Date): number {
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((startOfDay(later).getTime() - startOfDay(earlier).getTime()) / DAY_MS);
}

const pad = (value: number) => String(value).padStart(2, "0");

const timeOfDayFormatters = new Map<string, Intl.DateTimeFormat>();
let resolvedHourCycle: Intl.DateTimeFormatOptions["hourCycle"];
let hourCycleResolved = false;

function timeOfDayFormatter(): Intl.DateTimeFormat {
  if (!hourCycleResolved) {
    resolvedHourCycle = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).resolvedOptions().hourCycle;
    hourCycleResolved = true;
  }
  const key = String(resolvedHourCycle);
  let formatter = timeOfDayFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      hourCycle: resolvedHourCycle,
    });
    timeOfDayFormatters.set(key, formatter);
  }
  return formatter;
}

/** A clock time in the device's 12h/24h preference: "3:00 PM" or "15:00". */
export function formatTimeOfDay(date: Date | number): string {
  const d = toDate(date);
  try {
    return timeOfDayFormatter().format(d);
  } catch {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
}

/**
 * When a reset happens on the clock, relative to `baseline`: the time within a day, the short
 * weekday within a week, then "Dec 7, 3:00 PM". With no baseline the full date always prints.
 * Null when `baseline` is given and the reset is not in the future.
 */
export function formatResetAt(at: number | string | Date, baseline?: number): string | null {
  const date = new Date(at);
  const time = formatTimeOfDay(date);
  const dateText = `${MONTHS[date.getMonth()]} ${date.getDate()}, ${time}`;
  if (baseline === undefined) return dateText;
  const diffMs = date.getTime() - baseline;
  if (!Number.isFinite(diffMs) || diffMs <= 0) return null;
  if (diffMs < DAY_MS) return time;
  if (diffMs < 7 * DAY_MS) return `${SHORT_WEEKDAYS[date.getDay()]} ${time}`;
  return dateText;
}

/**
 * When data was last current, for a note that says it is old: the clock time today, the short weekday
 * within a week, then "Dec 7, 3:00 PM".
 */
export function formatUpdatedAt(at: number, now: number = Date.now()): string {
  const date = new Date(at);
  const time = formatTimeOfDay(date);
  const daysAgo = localCalendarDaysBetween(date, new Date(now));
  if (daysAgo <= 0) return time;
  if (daysAgo < 7) return `${SHORT_WEEKDAYS[date.getDay()]} ${time}`;
  return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${time}`;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * A chat timestamp, always on the 24-hour clock: "22:11", "Wednesday 22:11",
 * "14 May 2026, 22:11".
 */
export function formatMessageTimestamp(date: Date | number, now: Date | number = Date.now()): string {
  const d = toDate(date);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const daysAgo = localCalendarDaysBetween(d, toDate(now));
  if (daysAgo === 0) return time;
  if (daysAgo > 0 && daysAgo < 7) return `${WEEKDAYS[d.getDay()]} ${time}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${time}`;
}

export function formatDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) return "0s";
  const totalSeconds = durationMs / 1000;
  if (totalSeconds < 60) return `${Math.floor(totalSeconds)}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    const seconds = Math.floor(totalSeconds) % 60;
    return seconds === 0 ? `${totalMinutes}m` : `${totalMinutes}m ${seconds}s`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  return remMinutes === 0 ? `${hours}h` : `${hours}h ${remMinutes}m`;
}

// One shared minute clock: relative labels read it so they move once a minute. It starts on the
// first read and keeps running for the app's lifetime (one timer).
const minute = signal(Date.now());
let ticking = false;
/** The current time, updated once a minute (tracked). Read it in a binding next to a timestamp. */
export function nowMinute(): number {
  if (!ticking) {
    ticking = true;
    setInterval(() => minute.set(Date.now()), MINUTE_MS);
  }
  return minute();
}

/** Runs `run` once in the next microtask, however often the returned function is called before then. */
export function coalesced(run: () => void): () => void {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      run();
    });
  };
}
