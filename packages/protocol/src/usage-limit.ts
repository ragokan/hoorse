export { parsePoolRefusal as poolUsageLimit } from "opencode-improved/pool-refusal";

export interface PoolUsageLimit {
  retryAfterMs: number | null;
  /** The reset a remote pool host names instead of a countdown, on its own clock. */
  resetAt?: number;
}

function isSafeDelay(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function poolUsageLimitRetryAt(limit: PoolUsageLimit, recordedAt?: number): number | null {
  if (isSafeDelay(limit.resetAt)) return limit.resetAt;
  if (!isSafeDelay(limit.retryAfterMs) || !isSafeDelay(recordedAt)) return null;
  const retryAt = recordedAt + limit.retryAfterMs;
  return isSafeDelay(retryAt) && retryAt <= 8_640_000_000_000_000 ? retryAt : null;
}
