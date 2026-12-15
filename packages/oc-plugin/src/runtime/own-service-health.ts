import type { Plugin } from "@opencode/plugin";
import { problemTransition } from "./diagnostics";

/**
 * Tells "OpenCode cannot answer its own plugin" apart from a slow request.
 *
 * Every plugin request to its own server is a fetch inside OpenCode's process, which Bun caps at
 * 256 in flight and queues beyond. When that pool is full (or the process is blocked), each plugin
 * RPC that reads its own server fails at the caller's deadline with nothing to say why. A request
 * still unanswered after `slowMs` starts one `/api/info` probe; a probe that fails is one retained
 * `own_service.stalled` problem, and a later successful probe records its recovery.
 */
export const ownServiceHealthTiming = { slowMs: 10_000, probeMs: 5_000, intervalMs: 30_000 };

interface State {
  context?: Plugin.Context;
  probing: boolean;
  lastProbe: number;
  down: boolean;
  transition: ReturnType<typeof problemTransition>;
}

const sharedKey = Symbol.for("opencode-improved.own-service-health.v1");
const globals = globalThis as typeof globalThis & { [sharedKey]?: State };
const state: State = (globals[sharedKey] ??= {
  probing: false,
  lastProbe: -Infinity,
  down: false,
  transition: problemTransition(() => globals[sharedKey]?.context, {
    code: "own_service.stalled",
    message:
      "OpenCode did not answer its own plugin in time; its outbound HTTP requests may be exhausted. Restart OpenCode if this persists",
  }),
});

/**
 * The last probe failed recently: this process cannot fetch from its own server, so likely not at
 * all. While requests keep stalling, a probe runs every `intervalMs` and keeps this fresh; in a
 * process that has gone quiet the verdict lapses after two intervals, so subscribers can retry.
 * The retained problem still waits for a successful probe to record its recovery.
 */
export function ownServiceStalled() {
  return state.down && performance.now() - state.lastProbe < 2 * ownServiceHealthTiming.intervalMs;
}

/** Problems are recorded through the most recent Location's context. */
export function reportOwnServiceHealth(ctx: Plugin.Context) {
  state.context = ctx;
}

export interface RequestMonitor {
  /** Called when a request is sent; the result is called once with whether it was answered. */
  started(): (answered: boolean) => void;
}

export function ownServiceMonitor(
  probe: (signal: AbortSignal) => Promise<unknown>,
): RequestMonitor {
  return {
    started() {
      const timer = setTimeout(() => void check(probe), ownServiceHealthTiming.slowMs);
      return (answered) => {
        clearTimeout(timer);
        // Only a probe decides recovery, so a request that slipped through does not flap it.
        if (answered && state.down) void check(probe);
      };
    },
  };
}

async function check(probe: (signal: AbortSignal) => Promise<unknown>) {
  const now = performance.now();
  if (state.probing || now - state.lastProbe < ownServiceHealthTiming.intervalMs) return;
  state.probing = true;
  state.lastProbe = now;
  try {
    await probe(AbortSignal.timeout(ownServiceHealthTiming.probeMs));
    if (state.down) {
      state.down = false;
      await state.transition.recovered();
    }
  } catch (error) {
    state.down = true;
    await state.transition.failed("service", error);
  } finally {
    state.probing = false;
  }
}

/** Test reset. */
export function resetOwnServiceHealth() {
  state.probing = false;
  state.lastProbe = -Infinity;
  state.down = false;
}
