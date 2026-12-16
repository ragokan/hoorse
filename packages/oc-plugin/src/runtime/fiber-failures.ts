import { Cause, Effect, Exit } from "effect";
import { diagnosticReason, reportProblem } from "./problems";

interface FiberFailure {
  /** A fixed classification, never the exception's message. */
  reason: string;
  /** True when the fiber died of an unexpected defect rather than a typed failure. */
  defect: boolean;
}

type Reporter = (failure: FiberFailure) => void;

// One service owns every Location's fibers, so the reporter is process-wide too. The newest
// registration reports; unregistering restores nothing, because a closed Location has no problems
// left to store.
let reporter: Reporter | undefined;

export function setFiberFailureReporter(next: Reporter): () => void {
  reporter = next;
  return () => {
    if (reporter === next) reporter = undefined;
  };
}

/**
 * A background fiber ended in failure. Interruption is how fibers normally end and is not one.
 * Reporting must never change how the failure is retained, so a reporter that throws is ignored.
 */
export function reportFiberFailure(exit: Exit.Exit<unknown, unknown>): void {
  if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause) || !reporter) return;
  try {
    reporter({
      reason: diagnosticReason(Cause.squash(exit.cause)),
      defect: exit.cause.reasons.some(Cause.isDieReason),
    });
  } catch {
    // The failure stays retained, and `close` surfaces it.
  }
}

const REPORT_INTERVAL_MS = 10 * 60_000;
const MAX_TRACKED = 32;

/**
 * Reports a failure as a plugin problem. A task that fails on a timer fails the same way every
 * cycle; one problem per kind per interval keeps a single fault from flooding the log.
 */
export function fiberFailureProblems(options: { now?: () => number } = {}): Reporter {
  const lastReported = new Map<string, number>();
  return (failure) => {
    const now = (options.now ?? Date.now)();
    const key = `${failure.reason}:${failure.defect}`;
    const previous = lastReported.get(key);
    if (previous !== undefined && now - previous < REPORT_INTERVAL_MS) return;
    if (lastReported.size >= MAX_TRACKED) lastReported.delete(lastReported.keys().next().value!);
    lastReported.set(key, now);
    Effect.runSync(Effect.logError({ code: "background_task_failed", ...failure }));
    reportProblem({
      code: "background_task_failed",
      message: `A background plugin task ${failure.defect ? "died" : "failed"} (reason=${failure.reason}).`,
    });
  };
}
