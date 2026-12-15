import { vi } from "bun:test";
import { setImmediate } from "node:timers/promises";

export { waitFor } from "opencode-improved/test-utils/bun";

/** Advances fake timers a millisecond at a time, yielding between ticks so promise continuations can schedule the next timer before the clock passes its deadline. */
export async function advanceTimersByTimeAsync(milliseconds: number): Promise<void> {
  await setImmediate();
  if (milliseconds === 0) {
    vi.advanceTimersByTime(0);
    await setImmediate();
    return;
  }
  for (let elapsed = 0; elapsed < milliseconds;) {
    const step = Math.min(1, milliseconds - elapsed);
    vi.advanceTimersByTime(step);
    elapsed += step;
    await setImmediate();
  }
}
