import { Error as ToolError } from "@opencode/plugin/promise/tool";
import { ownService } from "./service.js";
import { holdAdmission } from "./admission.js";
import type { SessionInfo } from "@opencode/client";
import { Effect, Fiber, Semaphore } from "effect";
import { createCleanup } from "../runtime/cleanup.js";
import { joined, scopedPromise } from "../runtime/promise.js";
import { pluginService } from "../runtime/service.js";
import { ConfigError, upstreamCapacity } from "cc-proxy/control";

// Admission streams hold Bun fetch slots while native execution is being admitted. Share the
// budget across Locations and reloads, and retain each permit until its stream is closed.
const admissionBudgetKey = Symbol.for("opencode-improved.native-admission-budget.v1");
const globals = globalThis as typeof globalThis & {
  [admissionBudgetKey]?: Semaphore.Semaphore;
};
function admissionCapacity(environment: string | undefined) {
  try {
    return Math.min(32, upstreamCapacity(undefined, environment).safeMaximum);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // The proxy requires at least four slots; admission can still work with two or three.
    return Math.floor(Number(environment) / 2);
  }
}
const admissionLimit = admissionCapacity(process.env.BUN_CONFIG_MAX_HTTP_REQUESTS);
const admissionBudget = (globals[admissionBudgetKey] ??= Semaphore.makeUnsafe(admissionLimit));
// Resize the existing process-wide semaphore on hot reload, retaining all held permits.
Effect.runSync(admissionBudget.resize(admissionLimit));
const nativePermit = Symbol("native admission permit");
export type NativeAdmissionPermit = typeof nativePermit;

/** Take the shared permit before any native admission lock and release it after admission settles. */
export function withNativeAdmissionPermit<T>(
  run: (permit: NativeAdmissionPermit) => Promise<T>,
  signal?: AbortSignal,
) {
  if (admissionLimit < 1)
    throw new ToolError({ message: "Native admission needs at least two process fetch slots" });
  return pluginService().run(
    scopedPromise(() => run(nativePermit)).pipe(admissionBudget.withPermits(1)),
    signal,
  );
}

export function isDefaultFullAccess(permissions: SessionInfo["permissions"]) {
  if (permissions?.length !== 1) return false;
  const rule = permissions[0];
  return rule.action === "*" && rule.resource === "*" && rule.effect === "allow";
}

/** Native execution outlives this lease once its prompt is admitted. */
export function admitNative<T>(
  run: (
    track: (sessionID: string, metadata?: () => Promise<unknown>) => Promise<void>,
  ) => Promise<T>,
  callerSignal?: AbortSignal,
  permit?: NativeAdmissionPermit,
) {
  if (admissionLimit < 1)
    throw new ToolError({ message: "Native admission needs at least two process fetch slots" });
  const owner = pluginService();
  const cleanup = createCleanup();
  const abort = new AbortController();
  const admission = scopedPromise(async (current) => {
    const signal = AbortSignal.any([current, abort.signal]);
    const client = await ownService(signal);
    signal.throwIfAborted();
    if (owner.closed) throw new DOMException("Admission interrupted", "AbortError");
    const stopped = Promise.withResolvers<void>();
    const guard = owner.fork(Effect.never);
    guard.addObserver(() => stopped.resolve());
    cleanup.add(() => Effect.runPromise(Fiber.interrupt(guard)));
    const events = client.event.subscribe({ types: ["session.inbox.enqueued"], signal });
    const stream = events[Symbol.asyncIterator]();
    let childID: string | undefined;
    let releaseChild: (() => Promise<void>) | undefined;
    let prior = new Set<string>();
    function newInput(data: Record<string, unknown>) {
      return (
        data.sessionID === childID &&
        typeof data.inboxID === "string" &&
        !prior.has(data.inboxID) &&
        typeof data.item === "object" &&
        data.item !== null &&
        "type" in data.item &&
        data.item.type === "user"
      );
    }
    cleanup.add(() => releaseChild?.());
    cleanup.add(async () => {
      await stream.return?.();
    });
    async function inputs(sessionID: string, active: AbortSignal) {
      const [history, inbox] = await joined(
        [
          client.session.context({ sessionID }, { signal: active }),
          client.session.inbox.list({ sessionID }, { signal: active }),
        ],
        active,
      );
      return [
        ...history.filter((message) => message.type === "user"),
        ...inbox.filter((item) => item.type === "user"),
      ].map((item) => item.id);
    }
    // The connected frame establishes observation before the native executor can prompt.
    const connected = await stream.next();
    signal.throwIfAborted();
    if (owner.closed) throw new DOMException("Admission interrupted", "AbortError");
    if (connected.done) throw new ToolError({ message: "Child admission event stream ended" });
    let admitted = false;
    const observing = cleanup.run(
      scopedPromise(async (workerSignal) => {
        const active = AbortSignal.any([signal, workerSignal]);
        try {
          while (!active.aborted) {
            const next = await stream.next();
            if (next.done) break;
            const { type, data } = next.value;
            if (type === "session.inbox.enqueued" && newInput(data)) {
              admitted = true;
              return;
            }
          }
        } catch (error) {
          if (
            active.aborted &&
            error !== active.reason &&
            !(error instanceof Error && error.name === "AbortError")
          )
            throw error;
          // A lost native stream is reconciled with its input snapshots.
        }
        while (!active.aborted) {
          try {
            if (
              childID !== undefined &&
              (await inputs(childID, active)).some((id) => !prior.has(id))
            ) {
              admitted = true;
              return;
            }
          } catch (error) {
            if (active.aborted) throw error;
            // Keep the lease until native input proves admission or execution settles.
          }
          await Effect.runPromise(Effect.sleep(250), { signal: active }).catch((error: unknown) => {
            active.throwIfAborted();
            throw error;
          });
        }
      }),
    );
    const execution = run(async (sessionID, metadata) => {
      if (cleanup.closed || signal.aborted || owner.closed) return;
      await cleanup
        .run(
          scopedPromise(async (workerSignal) => {
            const active = AbortSignal.any([signal, workerSignal]);
            if (cleanup.closed || active.aborted || owner.closed) return;
            if (childID !== sessionID) {
              const release = await holdAdmission(sessionID, active);
              if (cleanup.closed || active.aborted || owner.closed) {
                await release();
                return;
              }
              releaseChild = release;
              prior = new Set(await inputs(sessionID, active));
              if (cleanup.closed || active.aborted || owner.closed) return;
              childID = sessionID;
            }
            await metadata?.();
          }),
        )
        .catch((error: unknown) => {
          if (
            !current.aborted &&
            abort.signal.aborted &&
            error instanceof Error &&
            error.name === "AbortError"
          )
            return;
          throw error;
        });
    });
    try {
      await Promise.race([observing, execution]);
    } finally {
      // An aborted observer proves nothing about Native's uninterruptible admit/wake tail.
      if (!admitted && callerSignal?.aborted && !owner.closed)
        await Promise.race([execution.catch(() => undefined), stopped.promise]);
    }
    return { execution };
  }).pipe(
    Effect.ensuring(
      Effect.promise(async () => {
        abort.abort();
        await cleanup.close();
      }),
    ),
  );
  return owner.run(
    permit === nativePermit ? admission : admission.pipe(admissionBudget.withPermits(1)),
    callerSignal,
  );
}
