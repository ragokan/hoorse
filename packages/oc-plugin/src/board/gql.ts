// Running one GraphQL call through `gh`, and reading its answer. `gh api graphql` exits 1 for a GraphQL
// error and still prints the answer, so a failure that printed JSON is an answer with `errors`.
import { isRecord } from "../shared/record";
import { runGh, type GhFailure, type GhOk } from "../work/gh";
import { isProjectScopeError, withProjectFallback } from "../work/graphql";
import type { GhStatus } from "./shared";

export interface GraphError {
  type?: string;
  message: string;
}
export interface GraphAnswer {
  data: Record<string, unknown> | null;
  errors: GraphError[];
}
export type GraphResult = GhOk<GraphAnswer> | GhFailure;

/** One gh call is bounded; a project read holds up to thirty: ten pages of ids and twenty of cards. */
export const GRAPH_TIMEOUT_MS = 25_000;

/** Strings go through `-f` (never coerced: an owner named like a number stays text), numbers through `-F`. */
function flags(vars: Record<string, string | number | undefined>): string[] {
  const args: string[] = [];
  for (const [name, value] of Object.entries(vars)) {
    if (value === undefined) continue;
    args.push(typeof value === "number" ? "-F" : "-f", `${name}=${value}`);
  }
  return args;
}

function answerOf(printed: string): GraphAnswer | undefined {
  let body: unknown;
  try {
    body = JSON.parse(printed);
  } catch {
    return undefined;
  }
  if (!isRecord(body)) return undefined;
  const data = isRecord(body.data) ? body.data : null;
  const errors = Array.isArray(body.errors)
    ? body.errors.flatMap((entry): GraphError[] => {
        if (!isRecord(entry) || typeof entry.message !== "string") return [];
        return [
          typeof entry.type === "string"
            ? { type: entry.type, message: entry.message }
            : { message: entry.message },
        ];
      })
    : [];
  return data === null && errors.length === 0 ? undefined : { data, errors };
}

/** `query` with `vars` through `gh api graphql`. */
export async function graphql(
  query: string,
  vars: Record<string, string | number | undefined> = {},
  opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<GraphResult> {
  const result = await runGh(["api", "graphql", "-f", `query=${query}`, ...flags(vars)], {
    signal: opts.signal,
    timeoutMs: opts.timeoutMs ?? GRAPH_TIMEOUT_MS,
  });
  const printed = result.ok ? result.value : result.stdout;
  if (printed === undefined) return result as GhFailure;
  const answer = answerOf(printed);
  if (answer) return { ok: true, value: answer };
  if (result.ok)
    return { ok: false, reason: "failed", message: "gh returned an unreadable GitHub response" };
  return result;
}

/** `graphql` that repeats once without the project fields when the token can't read them. */
export function graphqlWithProjects(
  build: (projects: boolean) => { query: string; vars?: Record<string, string | number> },
  opts: { signal?: AbortSignal; timeoutMs?: number; now?: () => number } = {},
): Promise<GraphResult> {
  return withProjectFallback(
    (projects) => {
      const { query, vars } = build(projects);
      return graphql(query, vars, opts);
    },
    (result) => result.ok && isProjectScopeError({ errors: result.value.errors }),
    opts.now,
  );
}

/** What an answer's errors say, one line. */
export function errorText(errors: readonly GraphError[]): string {
  return [...new Set(errors.map((error) => error.message.trim()).filter(Boolean))].join("; ");
}

/** Whether any error is of GitHub's `type`. */
export function hasErrorType(errors: readonly GraphError[], type: string): boolean {
  return errors.some((error) => error.type === type);
}

/** gh's status for a failed run: missing and signed-out are statuses, anything else is just an error. */
export function ghOf(failure: GhFailure): GhStatus {
  if (failure.reason === "missing") return "missing";
  if (failure.reason === "signed-out") return "signed-out";
  return "ok";
}

/**
 * `check` (gh's status, `gh auth status` at most once a minute: about 0.7 s) that, once it has answered, answers
 * at once with its last status while it checks again behind the answer. A read that finds gh signed out
 * since still fails as signed out, and the status after says so.
 */
export function knownGhStatus(
  check: (signal?: AbortSignal) => Promise<GhStatus>,
): (signal?: AbortSignal) => Promise<GhStatus> {
  let known: GhStatus | undefined;
  return async (signal) => {
    const checked = check(signal).then((status) => (known = status));
    if (known === undefined) return checked;
    checked.catch(() => undefined);
    return known;
  };
}
