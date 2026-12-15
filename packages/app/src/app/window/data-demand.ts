// Pausing data demand while nobody sees the app: readers' `enabled`, and React Query's focusManager,
// which stops refetch intervals while the app is in the background and refetches when it comes back.
// - Data is active while the main window is on the screen (`appVisible`): open, not minimized or
//   hidden, the app not in the background. With `actively`, also while the user works in it
//   (`appActivelyVisible`: the app in front and the main window focused).
// - A pause keeps what was read: a Core resource's release stops its reads, not its value.
// Call these in a component body or an effect: they belong to that owner and stop with it.
import { computed, effect, untracked } from "nsh";
import { appActivelyVisible, appVisible } from "./activity";

export interface DataDemandOptions {
  /** The reader's own condition (reactive). */
  when?: () => boolean;
  /** Pause also while the app is visible but the user works elsewhere (isAppActivelyVisible). */
  actively?: boolean;
}

export interface PollOptions extends DataDemandOptions {
  /**
   * Run as soon as demand starts or comes back when the last run is older than the interval
   * (a query's fetch on mount and refetch on focus). Default true.
   */
  immediate?: boolean;
}

/** useAppDataActive: the user can see the app, so readers keep their data live (reactive). */
export const appDataActive = appVisible;

function demand(options: DataDemandOptions) {
  return computed(() => (options.actively ? appActivelyVisible() : appVisible()) && (options.when?.() ?? true));
}

/**
 * Runs `start` whenever demand starts (the app is seen and `when` holds) and the function it
 * returns when demand ends: hidden, `when` false, or the owner gone. Use it for a subscription, a
 * watcher, or to reconcile an eventless value when the user comes back (subscribeToAppResume).
 */
export function whileAppDataActive(start: () => void | (() => void), options: DataDemandOptions = {}): void {
  const active = demand(options);
  effect(() => {
    if (!active()) return;
    const stop = untracked(start);
    return typeof stop === "function" ? stop : undefined;
  });
}

/** Something kept live while it is retained: a Core resource or store (`Retainable`). */
export interface DataRetainable {
  retain(): () => void;
}

/**
 * `retainWhileMounted` that lets go while the app is hidden: retains `target` while the owner lives
 * and data is active, and releases it in between. Its value stays; it reads again when retained.
 */
export function retainWhileAppDataActive<T extends DataRetainable>(target: T, options: DataDemandOptions = {}): T {
  whileAppDataActive(() => target.retain(), options);
  return target;
}

/**
 * Runs `run` every `intervalMs` while data is active (a query's `refetchInterval` without
 * `refetchIntervalInBackground`). It skips a tick while the previous run's promise is pending, and
 * reports a rejection to the console.
 */
export function pollWhileAppDataActive(run: () => unknown, intervalMs: number, options: PollOptions = {}): void {
  let last = Number.NEGATIVE_INFINITY;
  let running = false;
  const tick = () => {
    if (running) return;
    last = Date.now();
    let result: unknown;
    try {
      result = run();
    } catch (error) {
      console.error("poll failed", error);
      return;
    }
    if (result instanceof Promise) {
      running = true;
      result.catch((error) => console.error("poll failed", error)).finally(() => (running = false));
    }
  };
  whileAppDataActive(() => {
    if (options.immediate !== false && Date.now() - last >= intervalMs) tick();
    const timer = setInterval(tick, intervalMs);
    return () => clearInterval(timer);
  }, options);
}