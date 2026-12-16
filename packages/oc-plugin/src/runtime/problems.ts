import { Effect } from "effect";

export interface Problem {
  code: string;
  message: string;
  directory?: string;
  at: string;
}

// Process-wide, like the service: every Location's module copy shares these.
const key = Symbol.for("opencode-improved.problems.v2");
const globals = globalThis as typeof globalThis & { [key]?: Problem[] };

/** Classify known failures without retaining arbitrary exception messages, payloads or URLs. */
export function diagnosticReason(error: unknown): string {
  for (let depth = 0; depth < 3; depth++) {
    if (typeof error !== "object" || error === null) break;
    for (const field of ["code", "_tag", "type", "name"]) {
      const value: unknown = Reflect.get(error, field);
      if (typeof value === "string" && diagnosticReasons.has(value)) return value;
    }
    if (error instanceof Error && diagnosticReasons.has(error.constructor.name))
      return error.constructor.name;
    error = Reflect.get(error, "cause");
  }
  return "unknown_error";
}

const diagnosticReasons = new Set([
  "ENOENT",
  "EACCES",
  "EPERM",
  "EIO",
  "ENOSPC",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "AbortError",
  "TimeoutError",
  "NativeConnectionError",
  "NativeTransportError",
  "NativeNotFoundError",
  "JobsUnreadableError",
  "NativeResponseError",
  "SessionNotFoundError",
  "LocationNotFoundError",
  "ServiceUnavailableError",
  "service_unavailable",
  "service_owner_mismatch",
  "service_version_unsupported",
  "Integration.Authorization",
  "rpc.unavailable",
  "rpc.internal",
  "rpc.method_not_found",
]);

/**
 * Logs a problem as an OpenCode warning. Nothing is persisted: the latest 100 stay in memory so
 * the quiet periods below and test fixtures can see them.
 */
export function reportProblem(input: Omit<Problem, "at">): Problem {
  const problem: Problem = {
    code: input.code,
    message: input.message,
    ...(input.directory === undefined ? {} : { directory: input.directory }),
    at: new Date().toISOString(),
  };
  Effect.runSync(Effect.logWarning(problem));
  const recent = (globals[key] ??= []);
  recent.push(problem);
  if (recent.length > 100) recent.splice(0, recent.length - 100);
  return problem;
}

export function recentProblems(): readonly Problem[] {
  return globals[key] ?? [];
}

/**
 * A problem reported at most once per quiet period: the same code, directory and message within
 * `quietMs` is the same problem however often it is met, so a condition that holds for hours is one
 * warning rather than one per poll.
 */
export function reportProblemOnce(
  input: Omit<Problem, "at">,
  quietMs: number,
): Problem | undefined {
  // The clock `reportProblem` stamps with, so a problem is compared against the time it was written.
  const now = new Date().getTime();
  const recent = recentProblems().some(
    (problem) =>
      problem.code === input.code &&
      problem.directory === input.directory &&
      problem.message === input.message &&
      now - Date.parse(problem.at) >= 0 &&
      now - Date.parse(problem.at) < quietMs,
  );
  return recent ? undefined : reportProblem(input);
}
