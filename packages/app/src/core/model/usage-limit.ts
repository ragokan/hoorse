import { poolUsageLimit, poolUsageLimitRetryAt, type PoolUsageLimit } from "@hoorse/protocol/usage-limit";
import { formatResetAt, formatTimeOfDay } from "../time";

export type { PoolUsageLimit };

export const poolUsageLimitFromError = poolUsageLimit;

/**
 * The reset on the clock: the time within a day of when the failure was recorded, the weekday
 * within a week, then the date. With no recorded failure time (a remote pool host's reset) the
 * date and time always print, so the copy never depends on the wall clock at projection time.
 */
function resetAtText(at: number, recordedAt: number | undefined): string {
  const baseline = typeof recordedAt === "number" && Number.isSafeInteger(recordedAt) && recordedAt >= 0 ? recordedAt : undefined;
  return formatResetAt(at, baseline) ?? formatTimeOfDay(at);
}

export function poolUsageLimitMessage(limit: PoolUsageLimit, recordedAt?: number): string {
  const retryAt = poolUsageLimitRetryAt(limit, recordedAt);
  if (retryAt === null) return "Claude usage limited.";
  return `Claude usage limited. Resets at ${resetAtText(retryAt, recordedAt)}.`;
}
