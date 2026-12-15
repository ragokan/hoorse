import type { Plugin } from "@opencode/plugin";
import { Effect } from "effect";
import { diagnosticReason, reportProblem } from "./problems";

export type DiagnosticStage =
  | "catalog"
  | "service"
  | "active"
  | "token_read"
  | "request"
  | "events"
  | "authoritative_read"
  | "delivery";
export type FixedReason =
  | "no_token"
  | "http_auth"
  | "http_unavailable"
  | "no_body"
  | "stream_ended"
  | "invalid_event"
  | "event_too_large"
  | "native_probe_failed"
  | "catalog_unverified"
  | "snapshot_unknown"
  | "settlement_deadline"
  | "settlement_cancelled"
  | "settlement_native_unavailable";
interface Fields {
  sourceHostID?: string;
  destinationHostID?: string;
  sessionID?: string;
  operationID?: string;
}
export interface Diagnostic extends Fields {
  id: string;
  at: string;
  code: string;
  message: string;
  state: "failed" | "recovered";
  stage: DiagnosticStage;
  reason: string;
  attempts: number;
}
// Process-wide, like problems: the latest 100 transitions, for tests and fixtures.
const key = Symbol.for("opencode-improved.diagnostics.v2");
const globals = globalThis as typeof globalThis & { [key]?: Diagnostic[] };

export function recentDiagnostics(): readonly Diagnostic[] {
  return globals[key] ?? [];
}

/**
 * Fixed metadata only, logged as a warning on failure and as INFO on recovery. With a context, a
 * failure is also reported as a problem unless `retainProblem` is false.
 */
export async function recordDiagnostic(
  ctx: Plugin.Context | undefined,
  input: Omit<Diagnostic, "id" | "at">,
  options: { emit?: (entry: Diagnostic) => void; retainProblem?: boolean } = {},
) {
  const entry: Diagnostic = { ...input, id: crypto.randomUUID(), at: new Date().toISOString() };
  if (options.emit) options.emit(entry);
  else Effect.runSync(entry.state === "failed" ? Effect.logWarning(entry) : Effect.logInfo(entry));
  if (!ctx) return;
  const recent = (globals[key] ??= []);
  recent.push(entry);
  if (recent.length > 100) recent.splice(0, recent.length - 100);
  if (entry.state === "failed" && options.retainProblem !== false)
    reportProblem(diagnosticProblem(entry));
}

type DiagnosticProblem = Pick<Diagnostic, "code" | "message" | "stage" | "reason"> & Fields;

/** Report the warning without another failure/recovery transition. */
export function reportDiagnosticProblem(entry: DiagnosticProblem) {
  reportProblem(diagnosticProblem(entry));
}

function diagnosticProblem(entry: DiagnosticProblem) {
  return {
    code: entry.code,
    message: `${entry.message} (stage=${entry.stage}, reason=${entry.reason}${entry.operationID ? `, operation=${entry.operationID}, source=${entry.sourceHostID}, destination=${entry.destinationHostID}` : ""}).`,
  };
}

export function problemTransition(
  context: () => Plugin.Context | undefined,
  options: {
    code: string;
    /** A function is read at each report, e.g. to name a host by its current label. */
    message: string | (() => string);
    fields?: Fields;
    diagnostic?: (entry: Diagnostic) => void;
    /**
     * How long a failure may last before it is reported. A dependency that was starting, a peer
     * being re-registered or a deploy restarting the other side fails for a few seconds and
     * recovers on its own: reporting that stores a problem nobody can act on, and it stays there
     * after the recovery. A failure that outlasts the grace is reported once. A function
     * is read at each failure.
     */
    graceMs?: number | (() => number);
    /**
     * After a reported incident, a new one is not reported until this long after that report.
     * Repeated failures are one problem per quiet period, not two entries per transition
     * evicting every other retained problem. A failure that lasts past the period is reported.
     */
    quietMs?: number;
    /**
     * An incident lasting this long is reported even inside `quietMs`: the quiet period hides short
     * cycles, never a host that has really gone away.
     */
    sustainedMs?: number;
    now?: () => number;
  },
) {
  let attempts = 0;
  let firstFailureAt: number | undefined;
  let lastReportedAt: number | undefined;
  let reported = false;
  let stage: DiagnosticStage = "service";
  let reason = "unknown_error";
  // Select only opaque routing identities; never spread an Edge/grant/request into a diagnostic.
  const { sourceHostID, destinationHostID, sessionID, operationID } = options.fields ?? {};
  const fields = Object.fromEntries(
    Object.entries({ sourceHostID, destinationHostID, sessionID, operationID })
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => [name, value!.slice(0, 128)]),
  );
  return {
    async failed(nextStage: DiagnosticStage, error?: unknown, fixed?: FixedReason) {
      stage = nextStage;
      reason = fixed ?? diagnosticReason(error);
      attempts++;
      const now = (options.now ?? Date.now)();
      firstFailureAt ??= now;
      const grace =
        typeof options.graceMs === "function" ? options.graceMs() : (options.graceMs ?? 0);
      if (reported || now - firstFailureAt < grace) return;
      if (
        lastReportedAt !== undefined &&
        now - lastReportedAt < (options.quietMs ?? 0) &&
        now - firstFailureAt < (options.sustainedMs ?? Infinity)
      )
        return;
      reported = true;
      lastReportedAt = now;
      await recordDiagnostic(
        context(),
        {
          code: options.code,
          message: typeof options.message === "function" ? options.message() : options.message,
          ...fields,
          state: "failed",
          stage,
          reason,
          attempts,
        },
        { emit: options.diagnostic },
      );
    },
    async recovered() {
      if (!attempts) return;
      const count = attempts;
      attempts = 0;
      firstFailureAt = undefined;
      // Recovered within the grace: nothing was reported, so there is no incident to close.
      if (!reported) return;
      reported = false;
      await recordDiagnostic(
        context(),
        {
          code: options.code,
          message: typeof options.message === "function" ? options.message() : options.message,
          ...fields,
          state: "recovered",
          stage,
          reason,
          attempts: count,
        },
        { emit: options.diagnostic },
      );
    },
  };
}
