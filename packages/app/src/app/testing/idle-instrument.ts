// Idle-wakeup counters for idle-wakeups-app.tsx: wraps the app's setTimeout/setInterval and
// exposes named counters for transport and store activity. Imported first by the fixture entry so
// the wrappers are in place before any other app module schedules a timer.
export interface IdleTimerCount {
  created: number;
  fires: number;
}

export interface IdleSnapshot {
  timers: Record<string, IdleTimerCount>;
  counters: Record<string, number>;
}

const realSetTimeout = globalThis.setTimeout;
const realSetInterval = globalThis.setInterval;
const timerGlobals = globalThis as unknown as {
  setTimeout: typeof setTimeout;
  setInterval: typeof setInterval;
};

const timers = new Map<string, IdleTimerCount>();
const counters = new Map<string, number>();

export function bump(name: string, by = 1): void {
  counters.set(name, (counters.get(name) ?? 0) + by);
}

export function resetIdleCounters(): void {
  timers.clear();
  counters.clear();
}

export function idleSnapshot(): IdleSnapshot {
  const timerEntries = [...timers.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const counterEntries = [...counters.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    timers: Object.fromEntries(timerEntries.map(([key, value]) => [key, { ...value }])),
    counters: Object.fromEntries(counterEntries),
  };
}

/** Who scheduled a timer, from the stack at its creation: the first caller frames (name@line). */
function siteOf(stack: string | undefined): string {
  const frames: string[] = [];
  for (const raw of (stack ?? "").split("\n")) {
    const line = raw.trim();
    const named = /^at (.+?) \(([^)]+):(\d+):\d+\)$/.exec(line);
    if (named) {
      frames.push(named[1] + "@" + named[3]);
      continue;
    }
    const bare = /^at ([^@(]+):(\d+):\d+$/.exec(line);
    if (bare) frames.push(bare[1] + "@" + bare[2]);
  }
  // frames[0] is this wrapper (the stack starts where the timer is made); the rest is the caller.
  const caller = frames.slice(1, 4);
  return caller.length > 0 ? caller.join(" <-") : "unknown";
}

function timerKey(kind: "timeout" | "interval", delay: number, site: string): string {
  return kind + " " + delay + "ms @ " + site;
}

function countCreated(key: string): void {
  const entry = timers.get(key) ?? { created: 0, fires: 0 };
  entry.created += 1;
  timers.set(key, entry);
}

function countFire(key: string): void {
  const entry = timers.get(key) ?? { created: 0, fires: 0 };
  entry.fires += 1;
  timers.set(key, entry);
}

timerGlobals.setTimeout = ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  if (typeof callback !== "function") return realSetTimeout(callback as never, ms);
  const delay = Number(ms) || 0;
  const stack = new Error().stack;
  const key = timerKey("timeout", delay, siteOf(stack));
  countCreated(key);
  return realSetTimeout(() => {
    countFire(key);
    callback(...args);
  }, ms);
}) as typeof setTimeout;

timerGlobals.setInterval = ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  if (typeof callback !== "function") return realSetInterval(callback as never, ms);
  const delay = Number(ms) || 0;
  const stack = new Error().stack;
  const key = timerKey("interval", delay, siteOf(stack));
  countCreated(key);
  return realSetInterval(() => {
    countFire(key);
    callback(...args);
  }, ms);
}) as typeof setInterval;
