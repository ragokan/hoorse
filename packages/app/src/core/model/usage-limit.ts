import { poolUsageLimit, poolUsageLimitRetryAt, type PoolUsageLimit } from "@hoorse/protocol/usage-limit";
import { formatTimeOfDay } from "../time";

export type { PoolUsageLimit };

export const poolUsageLimitFromError = poolUsageLimit;

const DAY_MS = 86_400_000;

// Spelled out (like core/time.ts) so QuickJS Intl support cannot change the copy; the clock
// itself is formatTimeOfDay, which carries the device's resolved hour cycle.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function isSafeDelay(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * The reset on the clock: the time within a day of when the failure was recorded, the weekday
 * within a week, then the date. With no recorded failure time (a remote pool host's reset) the
 * date and time always print, so the copy never depends on the wall clock at projection time.
 */
function resetAtText(at: number, recordedAt: number | undefined): string {
  const time = formatTimeOfDay(at);
  const date = new Date(at);
  const dateText = `${MONTHS[date.getMonth()]} ${date.getDate()}, ${time}`;
  if (!isSafeDelay(recordedAt)) return dateText;
  const diffMs = at - recordedAt;
  if (diffMs < DAY_MS) return time;
  if (diffMs < 7 * DAY_MS) return `${WEEKDAYS[date.getDay()]} ${time}`;
  return dateText;
}

export function poolUsageLimitMessage(limit: PoolUsageLimit, recordedAt?: number): string {
  const retryAt = poolUsageLimitRetryAt(limit, recordedAt);
  if (retryAt === null) return "Claude usage limited.";
  return `Claude usage limited. Resets at ${resetAtText(retryAt, recordedAt)}.`;
}
