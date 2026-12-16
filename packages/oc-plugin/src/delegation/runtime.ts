import type { Context } from "@opencode/plugin/promise/plugin";
import type { Fiber } from "effect";
import { pluginService } from "../runtime/service";

interface CleanupCoordinator {
  ctx: Context;
  afterMs: number;
}
export interface Observation {
  latest?: Record<string, unknown>;
  version: number;
  generation: number;
  closed: boolean;
  sessionIDs: Set<string>;
  nativeTreeKnown: boolean;
  trackSessions(snapshot: Record<string, unknown>): void;
  invalidate(): void;
  publish(snapshot: Record<string, unknown>): void;
  finish(): void;
  changed(version: number, signal: AbortSignal): Promise<void>;
}

export interface Watcher {
  fibers: Fiber.Fiber<unknown, unknown>[];
  observation: Observation;
  connected: boolean;
}
interface Runtime {
  owner: ReturnType<typeof pluginService>;
  cleanup: Map<string, CleanupCoordinator>;
  watchers: Map<string, Watcher>;
}

const runtimeKey = Symbol.for("opencode-improved.delegation.runtime.v2");
const globals = globalThis as typeof globalThis & {
  [runtimeKey]?: Runtime;
};
export const runtime = (globals[runtimeKey] ??= createRuntime());

/** One in-memory snapshot and invalidation pulse, shared by every waiter for this child. */
export function createObservation(sessionID: string, refresh: () => void = () => {}): Observation {
  const listeners = new Set<() => void>();
  const notify = () => {
    observation.version++;
    for (const listener of listeners) listener();
  };
  const observation: Observation = {
    version: 0,
    generation: 0,
    closed: false,
    sessionIDs: new Set([sessionID]),
    nativeTreeKnown: false,
    invalidate() {
      observation.latest = undefined;
      observation.nativeTreeKnown = false;
      notify();
      refresh();
    },
    trackSessions(snapshot) {
      if (Array.isArray(snapshot.nativeSessionIDs)) {
        observation.nativeTreeKnown = snapshot.nativeSessionIDs.length > 0;
        observation.sessionIDs = new Set([
          sessionID,
          ...snapshot.nativeSessionIDs.filter(
            (id): id is string => typeof id === "string" && id.length <= 128,
          ),
        ]);
      }
    },
    publish(snapshot) {
      observation.latest = snapshot;
      observation.trackSessions(snapshot);
      notify();
    },
    finish() {
      observation.closed = true;
      notify();
    },
    changed(version, signal) {
      signal.throwIfAborted();
      if (observation.version !== version || observation.closed) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          listeners.delete(changed);
          signal.removeEventListener("abort", aborted);
        };
        const changed = () => {
          cleanup();
          resolve();
        };
        const aborted = () => {
          cleanup();
          reject(signal.reason);
        };
        listeners.add(changed);
        signal.addEventListener("abort", aborted, { once: true });
      });
    },
  };
  return observation;
}

function createRuntime(): Runtime {
  const owner = pluginService().child();
  const cleanup: Runtime["cleanup"] = new Map();
  const watchers: Runtime["watchers"] = new Map();
  owner.add(() => {
    cleanup.clear();
    watchers.clear();
  });
  return { owner, cleanup, watchers };
}
