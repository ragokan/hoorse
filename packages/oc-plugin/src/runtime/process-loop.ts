// A background loop that runs once per OpenCode process, on the service that owns the process. Every
// Location starts it, and it runs on one of two terms. By default it runs while at least one of them holds
// it and stops when the last releases it (the watch poller). An `outlive` loop runs for the life of the
// process instead: OpenCode unloads a Location after `location_idle_timeout` of no requests, and a loop that
// must keep working while nobody uses the host can't depend on one. Either also ends with the plugin service.
import { Effect } from "effect";
import { scopedPromise } from "./promise";
import { serviceRole } from "./service-role";
import { pluginService } from "./service";

interface Running {
  /** The contexts of the Locations that started it, newest last; the loop uses the newest. */
  holders: Set<{ ctx: unknown }>;
  /** Lives past its Locations: only the newest context is kept. */
  outlives: boolean;
  stop(): void;
}
const globals = globalThis as typeof globalThis & Record<symbol, Running | undefined>;

/** Whether loop `key` is running in this process now. */
export function processLoopRunning(key: symbol): boolean {
  return globals[key] !== undefined;
}

/** End loop `key` whatever holds it. */
export function stopProcessLoop(key: symbol): void {
  globals[key]?.stop();
  delete globals[key];
}

/**
 * Start this process's loop `key`, once, on the service that owns the process. `run` gets `current()`, the
 * newest holder's `ctx` (an older Location may be on its way out), and a signal that ends when the last
 * holder releases the loop (not an `outlive` loop) or the plugin service shuts down. A run that throws ends
 * quietly. Returns this holder's release; never throws. A plugin reload evaluates the module again but finds the
 * loop running, so the code it runs is the code it started with until the process restarts.
 */
export function startProcessLoop<T>(
  key: symbol,
  ctx: T,
  run: (current: () => T, signal: AbortSignal) => Promise<void>,
  options: { outlive?: boolean } = {},
): () => void {
  if (serviceRole(process.argv) !== "owner") return () => undefined;
  const outlive = options.outlive === true;
  const holder = { ctx };
  let running = globals[key];
  if (!running) {
    const holders = new Set<{ ctx: unknown }>();
    const current = () => [...holders].at(-1)!.ctx as T;
    const controller = new AbortController();
    running = { holders, outlives: outlive, stop: () => controller.abort() };
    holders.add(holder);
    try {
      pluginService().fork(
        scopedPromise((owned) => run(current, AbortSignal.any([owned, controller.signal]))).pipe(
          Effect.catch(() => Effect.void),
        ),
      );
    } catch {
      // The plugin service is shutting down: there is nothing to start.
      return () => undefined;
    }
    globals[key] = running;
  } else if (running.outlives) {
    // Only the newest context: an older Location may be gone, and nothing releases its holder.
    running.holders.clear();
    running.holders.add(holder);
  } else running.holders.add(holder);
  if (outlive) return () => undefined;
  const started = running;
  return () => {
    started.holders.delete(holder);
    if (started.holders.size > 0) return;
    started.stop();
    if (globals[key] === started) delete globals[key];
  };
}
/** Sleeps that never keep the process alive and end early when `signal` aborts. */
export function unrefSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref();
    signal?.addEventListener("abort", done, { once: true });
  });
}
