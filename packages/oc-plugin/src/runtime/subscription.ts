import { Deferred, Effect } from "effect";
import type { pluginService } from "./service";
import { scopedPromise } from "./promise";
import { diagnosticReason } from "./problems";

interface SubscriptionDiagnostic {
  label: string;
  state: "interrupted" | "recovered";
  reason: string;
  attempts: number;
}

function logDiagnostic(entry: SubscriptionDiagnostic) {
  Effect.runSync(entry.state === "interrupted" ? Effect.logWarning(entry) : Effect.logInfo(entry));
}

interface SubscriptionLifecycle {
  ready(): void;
  reconciled(): void;
}

/** Service events outlive Locations; readiness precedes callbacks that re-enter a Location. */
export function serviceSubscription(
  parent: ReturnType<typeof pluginService>,
  run: (signal: AbortSignal, lifecycle: SubscriptionLifecycle) => Promise<void>,
  options: {
    label: string;
    delay: number;
    nextDelay?: (delay: number) => number;
    prepare?: (signal: AbortSignal) => Promise<void>;
    diagnostic?: (entry: SubscriptionDiagnostic) => void;
  },
) {
  const owner = parent.child();
  const ready = Deferred.makeUnsafe<void, unknown>();
  owner.fork(
    Effect.gen(function* () {
      if (options.prepare) yield* scopedPromise(options.prepare);
      let connected = false;
      let delay = options.delay;
      let attempts = 0;
      let reason = "unknown_error";
      const report = options.diagnostic ?? logDiagnostic;
      for (;;) {
        const deadline = new AbortController();
        const timer = yield* Effect.forkChild(
          Effect.sleep(5000).pipe(Effect.andThen(Effect.sync(() => deadline.abort()))),
        );
        yield* scopedPromise(async (signal) => {
          await run(AbortSignal.any([signal, deadline.signal]), {
            ready() {
              signal.throwIfAborted();
              deadline.signal.throwIfAborted();
              timer.interruptUnsafe();
              connected = true;
              Deferred.doneUnsafe(ready, Effect.void);
            },
            reconciled() {
              delay = options.delay;
              if (attempts) {
                report({ label: options.label, state: "recovered", reason, attempts });
                attempts = 0;
              }
            },
          });
          signal.throwIfAborted();
          deadline.signal.throwIfAborted();
          throw new Error(`${options.label} event stream ended`);
        }).pipe(
          Effect.ensuring(Effect.sync(() => timer.interruptUnsafe())),
          Effect.catch((error) =>
            connected
              ? Effect.sync(() => {
                  attempts++;
                  reason = diagnosticReason(error);
                  if (attempts === 1)
                    report({ label: options.label, state: "interrupted", reason, attempts });
                })
              : Effect.fail(error),
          ),
        );
        yield* Effect.sleep(delay);
        delay = options.nextDelay?.(delay) ?? delay;
      }
    }).pipe(
      Effect.catch((error) => Deferred.fail(ready, error).pipe(Effect.asVoid)),
      Effect.onExit((exit) => Deferred.done(ready, exit)),
    ),
  );
  return owner.run(Deferred.await(ready)).catch(async (error: unknown) => {
    return owner.closeOnFailure(error, "Service subscription startup and cleanup failed");
  });
}
