// Turns a burst of change events into one read: `run` fires `delayMs` after the last `poke`, and
// never later than `maxWaitMs` after the first one, so a folder an agent writes in all the time still
// refreshes on a steady beat instead of once per file write (or never).

export interface CoalesceTiming {
  /** Quiet time after the last event before the read runs. */
  delayMs: number;
  /** The longest an unbroken stream of events may hold the read back. */
  maxWaitMs: number;
}

export interface Coalescer {
  /** An event arrived: schedule (or push back) the read. */
  poke(): void;
  /** Drop a scheduled read (the owner is hidden or gone). */
  cancel(): void;
}

export function createCoalescer(run: () => void, timing: CoalesceTiming): Coalescer {
  let idle: ReturnType<typeof setTimeout> | undefined;
  let longest: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (idle !== undefined) clearTimeout(idle);
    if (longest !== undefined) clearTimeout(longest);
    idle = undefined;
    longest = undefined;
  };
  const fire = () => {
    cancel();
    run();
  };
  return {
    poke() {
      if (idle !== undefined) clearTimeout(idle);
      idle = setTimeout(fire, timing.delayMs);
      longest ??= setTimeout(fire, timing.maxWaitMs);
    },
    cancel,
  };
}
