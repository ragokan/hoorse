import { vi } from "bun:test";
import { setImmediate, setTimeout } from "node:timers/promises";
import { runInNewContext } from "node:vm";

// Bun freezes the test realm's monotonic clocks too. A separate realm keeps a real deadline
// without advancing the timers under test. Invoke Date.now inside that realm: extracting the
// builtin can return the caller's frozen clock after repeated calls in Bun/JSC.
const realNow = runInNewContext("() => Date.now()") as () => number;
// Yield real I/O without spinning the CPU once the initial microtask work has settled.
const FAST_TURNS = 200;

export async function waitFor(
  assertion: () => unknown | Promise<unknown>,
  {
    timeout = 1_000,
    interval = 10,
    maxTurns = 10_000,
  }: { timeout?: number; interval?: number; maxTurns?: number } = {},
): Promise<void> {
  const deadline = realNow() + timeout;
  let turns = 0;
  for (;;) {
    try {
      await assertion();
      return;
    } catch (error) {
      if (vi.isFakeTimers()) {
        if (realNow() >= deadline)
          throw new Error(`waitFor timed out after ${timeout} ms with fake timers`, {
            cause: error,
          });
        if (turns++ >= maxTurns)
          throw new Error(`waitFor exceeded ${maxTurns} event-loop turns with fake timers`, {
            cause: error,
          });
        if (turns > FAST_TURNS) Bun.sleepSync(1);
        await setImmediate();
      } else {
        const remainingMs = deadline - realNow();
        if (remainingMs <= 0) throw error;
        await setTimeout(Math.min(interval, remainingMs));
      }
    }
  }
}
