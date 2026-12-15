/** Thresholds shared by request logs and foreground session waits. */
export const SLOW_REQUEST_MS = 3_000;
export const STALLED_REQUEST_MS = 10_000;

export function requestTimingLevel(durationMs: number): "warn" | "error" | null {
  if (durationMs >= STALLED_REQUEST_MS) return "error";
  if (durationMs >= SLOW_REQUEST_MS) return "warn";
  return null;
}

/** Do not measure work that spans a suspended process or a wall clock adjustment. */
export function hasTimingClockGap(wallElapsedMs: number, monotonicElapsedMs: number): boolean {
  return Math.abs(wallElapsedMs - monotonicElapsedMs) >= 1_000;
}
