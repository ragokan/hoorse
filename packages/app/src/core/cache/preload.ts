// Keeps the newest page of every main chat on a host while the app is idle, so any of them opens
// with its messages on screen (`SessionTimeline.seedKept`), including
// chats not opened since the app started. The pages go to the host's tail store (tail-store.ts).
// Never subagents; not while the user touches or scrolls, not while an open chat loads, and not under
// Low Data Mode or Data Saver (`reducedData`, NSH's `network().constrained`). Opening a phone's
// sidebar reads the newest root chats that changed at once (`pull`).
// `createCore` starts it on phones for every host and on desktops for remote hosts only: a local
// daemon opens in about 10 ms, so preloading its chats would only copy them.
import { effect } from "nsh";
import { isConnectionEnded, isNotFound, type Page } from "../api";
import { reducedData } from "../hosts/reduced-data";
import type { MessageInfo, SessionInfo } from "../types";
import { CACHE_MESSAGES } from "./tail-store";
import { lastInteraction, onInteraction } from "./interaction";

/** The root chats each host keeps a page of: twice the ten or so the owner keeps. */
export const PRELOAD_ROOTS = 20;
/** How long the user's touches and the host's own reads must have been quiet before a read. */
export const PRELOAD_QUIET_MS = 1_500;
/** A root chat that changed is read again this long after its latest change. */
export const PRELOAD_CHANGE_MS = 2_000;
/**
 * Opening the sidebar reads the newest root chats that changed at once (`pull`), the ones a tap
 * is likeliest to open, for this long, and at most once in it.
 */
export const PULL_ROOTS = 6;
export const PULL_MS = 5_000;
/** The same open reads the stored pages of about a phone sidebar's screenful into memory (`HostStore.pullRoots`). */
export const WARM_ROOTS = 12;
const DESKTOP_OS: ReadonlySet<string> = new Set(["macos", "windows", "linux"]);

/**
 * Whether `createCore` starts the idle preload for a host of `kind` on `os`: phones preload every
 * host, desktops preload remote hosts only (the local daemon opens in about 10 ms), the web
 * preloads none. `enabled` (the `preload` option) overrides the platform default.
 */
export function preloadsHost(os: string, kind: "local" | "remote", enabled?: boolean): boolean {
  if (enabled !== undefined) return enabled;
  if (os === "ios" || os === "android") return true;
  return kind === "remote" && DESKTOP_OS.has(os);
}
// While pulling, a read waits only this long after the host's own reads, not for the touches.
const PULL_QUIET_MS = 250;
// A read that failed waits this long, doubling, and a chat is given up after three failures until
// its catalog entry moves. A read cut off by backgrounding or a reconnect is not the chat's failure.
const RETRY_MS = 30_000;
const ATTEMPTS = 3;
// Permanent refusals, as core's errors carry them.
const PERMANENT_REFUSALS: ReadonlySet<string> = new Set([
  "bad_request",
  "not_allowed",
  "permission_denied",
  "too_large",
  "version_mismatch",
  "session_archived",
]);

export interface PreloadTarget {
  info: SessionInfo;
  running: boolean;
  /** The `time.updated` of the page kept for it. */
  stored: number | undefined;
}

export interface PreloadHost {
  /** The newest `limit` root chats, less the open ones. */
  targets(limit: number): readonly PreloadTarget[];
  /** In the foreground, connected and its catalog read. */
  ready(): boolean;
  /** A read the app started for what is on screen is in flight. */
  busy(): boolean;
  read(sessionID: string, limit: number, signal: AbortSignal): Promise<Page<MessageInfo>>;
  /** Keeps the page as the chat's. False when it can't be kept for that catalog entry. */
  keep(info: SessionInfo, page: Page<MessageInfo>): boolean;
  /** Calls the listener when the catalog, the stream or the connection may have changed. */
  subscribe(listener: () => void): () => void;
  /** Calls the listener when a read for what is on screen starts (`busy` turns true). */
  onRead(listener: () => void): () => void;
}

export interface PreloadEnvironment {
  now(): number;
  setTimeout(run: () => void, delay: number): unknown;
  clearTimeout(timer: unknown): void;
  /** When the user last touched or scrolled the app (`interaction.ts`). */
  lastInteraction(): number;
  /** Calls the listener on each of the user's touches. */
  onInteraction(listener: () => void): () => void;
  /** Low Data Mode (iOS, macOS) or Android Data Saver, from NSH's network().constrained. */
  reducedData(): boolean;
  /** Calls the listener when `reducedData` may have changed (NSH's `network()` is reactive). */
  onReducedDataChange(listener: () => void): () => void;
  /** Runs `run` once nothing else is queued; returns its cancel. */
  whenIdle(run: () => void): () => void;
}

// Low Data Mode is a macOS setting too, and desktop preloads are background reads like a phone's:
// reducedData(true) reads NSH's network().constrained on every platform.
const reducedListeners = new Set<() => void>();
let watchingReduced = false;
function onReducedDataChange(listener: () => void): () => void {
  reducedListeners.add(listener);
  if (!watchingReduced) {
    watchingReduced = true;
    let first = true;
    effect(() => {
      reducedData(true); // Tracked: the effect runs again when network() changes.
      if (first) {
        first = false;
        return;
      }
      for (const each of [...reducedListeners]) each();
    });
  }
  return () => void reducedListeners.delete(listener);
}

export const preloadEnvironment: PreloadEnvironment = {
  now: () => Date.now(),
  setTimeout: (run, delay) => setTimeout(run, delay),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  lastInteraction,
  onInteraction,
  reducedData: () => reducedData(true),
  onReducedDataChange,
  // NSH has no requestIdleCallback: the next turn of the event loop stands in for the idle frame.
  whenIdle(run) {
    const timer = setTimeout(run, 0);
    return () => clearTimeout(timer);
  },
};

const code = (failure: unknown) => (failure as { code?: unknown } | null)?.code;

/**
 * Keeps a page of every root chat on the host while the app is idle. One read at a time of the
 * newest page, of a chat with no page or one older than its catalog entry, newest first; a chat
 * that changed waits `PRELOAD_CHANGE_MS` after its latest change. A running chat waits for its run
 * to end, which moves its entry. Reads wait for the user's touches and the host's own reads to be
 * quiet, then for an idle turn, and stop under reduced data. A touch or a read for the screen stops
 * the read in flight, so it never shares the connection with the open chat's. Opening the sidebar
 * reads the newest root chats that changed at once, between the host's reads (`pull`): their
 * catalog entries say which changed, so it checks nothing else.
 */
export function createRootPreload(host: PreloadHost, env: PreloadEnvironment = preloadEnvironment) {
  let disposed = false;
  let reading: AbortController | null = null;
  let cancelIdle: (() => void) | null = null;
  let timer: unknown;
  let timerAt = Infinity;
  let woken = false;
  let busyAt = -Infinity;
  let pullUntil = -Infinity;
  // The update time each listed root was seen with, and when it was first seen with it.
  const seen = new Map<string, { updated: number; at: number }>();
  // A chat whose read failed or could not be kept, for the update time it failed at.
  const failures = new Map<string, { updated: number; count: number; retryAt: number }>();
  // The update time of each page this preload kept. One the tail bound let go since is not read
  // again until its chat moves: the bound lets the oldest go, and a read would push out another.
  const kept = new Map<string, number>();
  const has = ({ info, stored }: PreloadTarget) => stored === info.time.updated || kept.get(info.id) === info.time.updated;

  function schedule(delay: number) {
    const at = env.now() + delay;
    if (timer !== undefined && timerAt <= at) return;
    if (timer !== undefined) env.clearTimeout(timer);
    timerAt = at;
    timer = env.setTimeout(() => {
      timer = undefined;
      timerAt = Infinity;
      pump();
    }, delay);
  }

  function quietAt() {
    if (env.now() < pullUntil) return busyAt + PULL_QUIET_MS;
    return Math.max(env.lastInteraction(), busyAt) + PRELOAD_QUIET_MS;
  }
  // When a chat that changed is due: `PRELOAD_CHANGE_MS` after its latest change, or at once for the
  // newest while the sidebar pulls. `rank` is its place among the targets, newest first.
  function dueAt(id: string, rank: number, now: number) {
    return now < pullUntil && rank < PULL_ROOTS ? now : seen.get(id)!.at + PRELOAD_CHANGE_MS;
  }

  // Notes when each listed root changed, so a change waits from when it happened even while the
  // user keeps the reads waiting.
  function observe(now: number) {
    const targets = host.targets(PRELOAD_ROOTS);
    const listed = new Set(targets.map((target) => target.info.id));
    for (const id of seen.keys()) if (!listed.has(id)) seen.delete(id);
    for (const id of failures.keys()) if (!listed.has(id)) failures.delete(id);
    for (const { info } of targets) {
      const last = seen.get(info.id);
      // First seen now: whatever changed did so before, so it is read at once.
      if (last?.updated !== info.time.updated) seen.set(info.id, { updated: info.time.updated, at: last ? now : -Infinity });
    }
    return targets;
  }

  function next(targets: readonly PreloadTarget[], now: number): PreloadTarget | number | undefined {
    let wait = Infinity;
    for (const [rank, target] of targets.entries()) {
      const { id, time } = target.info;
      if (has(target) || target.running) continue;
      // The pull reads only the newest; the rest wait for it to end and for quiet.
      if (now < pullUntil && rank >= PULL_ROOTS) continue;
      const failed = failures.get(id);
      if (failed?.updated === time.updated && failed.retryAt > now) {
        wait = Math.min(wait, failed.retryAt - now);
        continue;
      }
      const due = dueAt(id, rank, now);
      if (due > now) {
        wait = Math.min(wait, due - now);
        continue;
      }
      return target;
    }
    return wait < Infinity ? wait : undefined;
  }

  function pump() {
    if (disposed || reading || cancelIdle || !host.ready()) return;
    const now = env.now();
    const targets = observe(now);
    // Under reduced data nothing is scheduled: the change listener wakes the pump.
    if (env.reducedData()) return;
    if (host.busy()) busyAt = now;
    if (quietAt() > now) return schedule(quietAt() - now);
    const job = next(targets, now);
    if (job === undefined) return;
    if (typeof job === "number") return schedule(job);
    cancelIdle = env.whenIdle(() => {
      cancelIdle = null;
      void run(job);
    });
  }

  function fail(target: PreloadTarget, failure: unknown) {
    const { id, time } = target.info;
    // Backgrounding or a reconnect cut it off: the read waits for the host to be ready and quiet.
    if (isConnectionEnded(failure) || code(failure) === "cancelled") {
      busyAt = env.now();
      return;
    }
    const previous = failures.get(id);
    const count = (previous?.updated === time.updated ? previous.count : 0) + 1;
    const refused = code(failure);
    const permanent = isNotFound(failure) || (typeof refused === "string" && PERMANENT_REFUSALS.has(refused));
    failures.set(id, {
      updated: time.updated,
      count,
      retryAt: permanent || count >= ATTEMPTS ? Infinity : env.now() + RETRY_MS * 2 ** (count - 1),
    });
  }

  async function run(job: PreloadTarget) {
    // Touched, or the host started a read, while waiting for the idle turn.
    if (disposed || !host.ready() || host.busy() || quietAt() > env.now()) return pump();
    // The chat as it is now: it may have changed, started running, been opened or been read.
    const now = env.now();
    const targets = observe(now);
    const rank = targets.findIndex(({ info }) => info.id === job.info.id);
    const target = targets[rank];
    if (!target || target.running || has(target) || dueAt(target.info.id, rank, now) > now) return pump();
    const abort = new AbortController();
    reading = abort;
    try {
      const page = await host.read(target.info.id, CACHE_MESSAGES, abort.signal);
      if (abort.signal.aborted) return;
      if (host.keep(target.info, page)) {
        failures.delete(target.info.id);
        kept.set(target.info.id, target.info.time.updated);
      }
      // Not kept for this entry (it moved, started running or was opened): not read again for it.
      else failures.set(target.info.id, { updated: target.info.time.updated, count: ATTEMPTS, retryAt: Infinity });
    } catch (failure) {
      if (!abort.signal.aborted) fail(target, failure);
    } finally {
      if (reading === abort) reading = null;
      pump();
    }
  }

  function wake() {
    if (woken || disposed) return;
    woken = true;
    queueMicrotask(() => {
      woken = false;
      pump();
    });
  }
  // The user touched the app or the host started a read for the screen: the read in flight stops
  // (an abort is not a failure) and waits for quiet again.
  function yieldReads() {
    if (!reading) return;
    busyAt = env.now();
    reading.abort();
  }
  // While pulling, the touches are the reader's in the sidebar, which the reads are for.
  const stops = [
    host.subscribe(wake),
    env.onReducedDataChange(wake),
    host.onRead(yieldReads),
    env.onInteraction(() => {
      if (env.now() >= pullUntil) yieldReads();
    }),
  ];
  wake();

  return {
    /** The sidebar opened: read the newest changed root chats now (`PULL_ROOTS`, `PULL_MS`). */
    pull() {
      const now = env.now();
      if (disposed || now < pullUntil) return;
      pullUntil = now + PULL_MS;
      if (timer !== undefined) env.clearTimeout(timer);
      timer = undefined;
      timerAt = Infinity;
      wake();
      // Back to waiting for quiet once the pull ends.
      schedule(PULL_MS);
    },
    dispose() {
      disposed = true;
      reading?.abort();
      reading = null;
      cancelIdle?.();
      cancelIdle = null;
      if (timer !== undefined) env.clearTimeout(timer);
      timer = undefined;
      stops.forEach((stop) => stop());
    },
  };
}