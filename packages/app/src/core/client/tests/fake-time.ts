// The fake clock and microtask flush the QuickJS tests that script timers share (wire-capture, hosts/probe-client).
// A fake clock for the reconnect case: nsh/test's manual clock drives an opened
// app, not globals in this file, so patch setTimeout/clearTimeout/setInterval/
// clearInterval, performance and Date.now here and restore them afterwards. The shared
// client reads all three at call time, so the patch reaches it; advance() fires due timers
// in time order, setting the clock to each due time first. Timers scheduled under the fake
// clock are abandoned on restore (the case closes the client right after restoring).
const timerGlobals = globalThis as unknown as {
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
  setInterval: typeof setInterval;
  clearInterval: typeof clearInterval;
};

export function fakeTime(options: { baseDate?: number; patchDate?: boolean } = {}) {
  const baseDate = options.baseDate ?? Date.now();
  let elapsed = 0;
  let sequence = 0;
  interface FakeTimer {
    at: number;
    intervalMs: number | null;
    callback: (...args: unknown[]) => void;
    args: unknown[];
  }
  const timers = new Map<number, FakeTimer>();
  const schedule = (callback: (...args: unknown[]) => void, ms: number, args: unknown[], intervalMs: number | null) => {
    sequence += 1;
    timers.set(sequence, { at: elapsed + Math.max(0, ms || 0), intervalMs, callback, args });
    return sequence;
  };
  const original = {
    setTimeout: timerGlobals.setTimeout,
    clearTimeout: timerGlobals.clearTimeout,
    setInterval: timerGlobals.setInterval,
    clearInterval: timerGlobals.clearInterval,
    performance: globalThis.performance,
    dateNow: Date.now,
    date: globalThis.Date,
  };
  timerGlobals.setTimeout = ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    schedule(callback, ms ?? 0, args, null)) as typeof setTimeout;
  timerGlobals.clearTimeout = ((handle?: unknown) => {
    timers.delete(handle as number);
  }) as typeof clearTimeout;
  timerGlobals.setInterval = ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    schedule(callback, ms ?? 0, args, Math.max(0, ms ?? 0) || 1)) as typeof setInterval;
  timerGlobals.clearInterval = ((handle?: unknown) => {
    timers.delete(handle as number);
  }) as typeof clearInterval;
  globalThis.performance = { now: () => elapsed, timeOrigin: baseDate } as typeof globalThis.performance;
  Date.now = () => baseDate + elapsed;
  if (options.patchDate) {
    // Date.now alone does not move new Date(): uploadFile's default modifiedAt is
    // new Date().toISOString(), so the constructor itself is patched for that case.
    const RealDate = original.date;
    class FakeDate extends RealDate {
      constructor(...args: any[]) {
        super(...((args.length > 0 ? args : [baseDate + elapsed]) as [number]));
      }
      static now(): number {
        return baseDate + elapsed;
      }
    }
    globalThis.Date = FakeDate as typeof Date;
  }
  let restored = false;
  return {
    restore: () => {
      if (restored) return;
      restored = true;
      timerGlobals.setTimeout = original.setTimeout;
      timerGlobals.clearTimeout = original.clearTimeout;
      timerGlobals.setInterval = original.setInterval;
      timerGlobals.clearInterval = original.clearInterval;
      globalThis.performance = original.performance;
      // The real Date first: with patchDate, Date is FakeDate here, and setting Date.now before
      // swapping it back would leave the real Date.now frozen at the fake time.
      globalThis.Date = original.date;
      Date.now = original.dateNow;
    },
    advance: (ms: number) => {
      const target = elapsed + ms;
      for (;;) {
        let nextId: number | undefined;
        let next: FakeTimer | undefined;
        for (const [id, timer] of timers) {
          if (timer.at > target) continue;
          if (!next || timer.at < next.at) {
            next = timer;
            nextId = id;
          }
        }
        if (!next || nextId === undefined) break;
        elapsed = next.at;
        if (next.intervalMs === null) timers.delete(nextId);
        else next.at = elapsed + next.intervalMs;
        next.callback(...next.args);
      }
      elapsed = target;
    },
  };
}

export async function flushMicrotasks(times = 60): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}
