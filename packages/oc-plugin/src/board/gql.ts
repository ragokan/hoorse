// Running one GraphQL call, and reading its answer. A call goes to GitHub over HTTP, with the token of the
// Board's settings file when it has one (`board/env.ts`), else with gh's, read once through `gh auth token`.
// Either token is held in this process's memory only (never logged, stored or put in a message): starting gh
// for each call cost about 0.25 s. A token GitHub refuses falls to the next: the file's is left alone until
// the file changes, then gh's. gh carries the call when GH_HOST names another host (the file's token is for
// github.com, so it is skipped), when gh's token can't be read for a reason other than gh missing or signed
// out, or when GitHub can't be reached over HTTP (then with the file's token in `GH_TOKEN`, for that child
// only). `gh api graphql` exits 1 for a GraphQL error and still prints the answer, so a failure that printed
// JSON is an answer with `errors`; over HTTP that answer comes back as it is.
import { isRecord } from "../shared/record";
import { runGh, type GhFailure, type GhOk } from "../work/gh";
import { completeChecks, isProjectScopeError, withProjectFallback } from "../work/graphql";
import type { WorkStorage } from "../work/writer";
import { noteTokenSource, readBoardSettings, refuseFileToken } from "./env";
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

/** A failure because GitHub's rate limit is spent: `retryAt` (epoch ms) is when it lets this account in again. */
type RateLimited = GhFailure & { retryAt: number };

/** When a rate-limited call may be repeated, if the failure says (only the background refresh reads it). */
export function retryAtOf(failure: GhFailure): number | undefined {
  const { retryAt } = failure as Partial<RateLimited>;
  return typeof retryAt === "number" ? retryAt : undefined;
}

/**
 * When GitHub's headers say this account may call again, epoch ms: `retry-after` seconds from `now` (a secondary
 * limit), else `x-ratelimit-reset` (epoch seconds) when none are left.
 */
function resetOf(headers: Headers, now: number): number | undefined {
  const after = Number(headers.get("retry-after"));
  if (headers.has("retry-after") && Number.isFinite(after) && after >= 0) return now + after * 1000;
  const reset = Number(headers.get("x-ratelimit-reset"));
  return headers.get("x-ratelimit-remaining") === "0" && Number.isFinite(reset) && reset > 0
    ? reset * 1000
    : undefined;
}

/** Tests point the Board's GraphQL at a fake GitHub through this variable. */
export const GRAPHQL_URL_ENV = "OPENCODE_IMPROVED_GITHUB_GRAPHQL_URL";

const GRAPHQL_URL = "https://api.github.com/graphql";
const tokenKey = Symbol.for("opencode-improved.board.gh-token.v1");
const globals = globalThis as typeof globalThis & {
  [tokenKey]?: Promise<GhOk<string> | GhFailure>;
};

/** Test hook: forget gh's token. */
export function resetGhToken() {
  delete globals[tokenKey];
}

/** gh's token, read once and shared; a failed read is not kept. The caller's signal doesn't cut it. */
function ghToken(): Promise<GhOk<string> | GhFailure> {
  const reading = (globals[tokenKey] ??= runGh(["auth", "token"]).then(
    (result): GhOk<string> | GhFailure => {
      const token = result.ok ? result.value.trim() : "";
      if (token) return { ok: true, value: token };
      if (globals[tokenKey] === reading) delete globals[tokenKey];
      return result.ok ? { ok: false, reason: "failed", message: "gh printed no token" } : result;
    },
  ));
  return reading;
}

/** Drop `token` if it is still the one held: GitHub refused it. */
function dropToken(token: string) {
  void globals[tokenKey]?.then((held) => {
    if (held.ok && held.value === token) delete globals[tokenKey];
    return undefined;
  });
}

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

interface GraphOpts {
  signal?: AbortSignal;
  timeoutMs?: number;
}
type Vars = Record<string, string | number | undefined>;

/** GH_HOST names a host other than github.com: gh carries the call with its own auth. */
function onOtherHost(): boolean {
  const host = process.env.GH_HOST;
  return Boolean(host) && host !== "github.com";
}

/** The settings file's token, unless it was refused or GH_HOST names another host. */
async function fileToken(): Promise<string | undefined> {
  return onOtherHost() ? undefined : (await readBoardSettings()).token;
}

/**
 * `check` (gh's status) that answers "ok" at once while the settings file's token is in use: it needs neither
 * `gh auth status` (0.7 s) nor gh itself.
 */
export function fileTokenStatus(
  check: (signal?: AbortSignal) => Promise<GhStatus>,
): (signal?: AbortSignal) => Promise<GhStatus> {
  return async (signal) => ((await fileToken()) === undefined ? check(signal) : "ok");
}

/** `result` without `token` in what it says: a failure's message, or what gh printed. */
function withoutToken(result: GraphResult, token: string): GraphResult {
  if (result.ok) return result;
  const clean = (text: string) => text.replaceAll(token, "[token]");
  return {
    ...result,
    message: clean(result.message),
    ...(result.stdout === undefined ? {} : { stdout: clean(result.stdout) }),
  };
}

/**
 * `query` with `vars`, over HTTP with the settings file's token, else with gh's, or through `gh api graphql`
 * when HTTP can't carry it.
 */
export async function graphql(
  query: string,
  vars: Vars = {},
  opts: GraphOpts = {},
): Promise<GraphResult> {
  if (onOtherHost()) {
    noteTokenSource("gh");
    return graphqlByGh(query, vars, opts);
  }
  const token = (await readBoardSettings()).token;
  if (token !== undefined) {
    const sent = await post(query, vars, token, opts);
    // Refused: gh's token carries this call, and the file's waits for the file to change.
    if (sent === "refused") refuseFileToken(token);
    else {
      noteTokenSource("file");
      if (sent !== "unreachable") return withoutToken(sent, token);
      const byGh = await graphqlByGh(query, vars, opts, token);
      // gh was only the carrier of a token it was given: not having it is not a gh that is missing.
      if (!byGh.ok && byGh.reason === "missing")
        return { ok: false, reason: "failed", message: "GitHub could not be reached" };
      return withoutToken(byGh, token);
    }
  }
  return graphqlWithGhToken(query, vars, opts);
}

/** `graphql` with gh's own token, read once through `gh auth token`. */
async function graphqlWithGhToken(
  query: string,
  vars: Vars,
  opts: GraphOpts,
): Promise<GraphResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await ghToken();
    if (!token.ok) return token.reason === "failed" ? graphqlByGh(query, vars, opts) : token;
    noteTokenSource("gh");
    const sent = await post(query, vars, token.value, opts);
    if (sent === "unreachable") return graphqlByGh(query, vars, opts);
    if (sent !== "refused") return withoutToken(sent, token.value);
    dropToken(token.value);
    // Let the drop land before reading again.
    await Promise.resolve();
  }
  return { ok: false, reason: "signed-out", message: "GitHub refused gh's token on this host" };
}

/** One POST to GitHub's GraphQL: its answer, a failure, "refused" (401) or "unreachable" (no HTTP answer). */
async function post(
  query: string,
  vars: Vars,
  token: string,
  opts: GraphOpts,
): Promise<GraphResult | "refused" | "unreachable"> {
  const timeoutMs = opts.timeoutMs ?? GRAPH_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const variables = Object.fromEntries(
    Object.entries(vars).filter(([, value]) => value !== undefined),
  );
  let status: number;
  let statusText: string;
  let printed: string;
  let headers: Headers;
  try {
    const response = await fetch(process.env[GRAPHQL_URL_ENV] || GRAPHQL_URL, {
      method: "POST",
      headers: {
        authorization: `bearer ${token}`,
        "content-type": "application/json",
        "user-agent": "hoorse-oc-plugin",
      },
      body: JSON.stringify({ query, variables }),
      signal,
    });
    ({ status, statusText, headers } = response);
    printed = await response.text();
  } catch {
    if (opts.signal?.aborted) return { ok: false, reason: "failed", message: "gh was cancelled" };
    if (timeout.aborted)
      return { ok: false, reason: "failed", message: `GitHub timed out after ${timeoutMs}ms` };
    return "unreachable";
  }
  if (status === 401) return "refused";
  const answer = answerOf(printed);
  // GraphQL's own rate limit answers 200 with no data: a failure, with the time the headers name.
  if (answer && answer.data === null && hasErrorType(answer.errors, "RATE_LIMITED"))
    return limited(errorText(answer.errors), resetOf(headers, Date.now()));
  if (answer) return { ok: true, value: answer };
  if (status >= 200 && status < 300)
    return { ok: false, reason: "failed", message: "GitHub returned an unreadable response" };
  const message = `HTTP ${status}: ${messageOf(printed) ?? statusText}`;
  return status === 403 || status === 429
    ? limited(message, resetOf(headers, Date.now()))
    : { ok: false, reason: "failed", message };
}

/** A failed call, with the time a rate limit ends when the headers gave one. */
function limited(message: string, retryAt: number | undefined): GhFailure {
  const failure: GhFailure = { ok: false, reason: "failed", message };
  return retryAt === undefined ? failure : Object.assign(failure, { retryAt });
}

/** The `message` of a JSON error body (a rate limit, an abuse limit), if it has one. */
function messageOf(printed: string): string | undefined {
  try {
    const body: unknown = JSON.parse(printed);
    return isRecord(body) && typeof body.message === "string" ? body.message : undefined;
  } catch {
    return undefined;
  }
}

/** `query` with `vars` through `gh api graphql`: with its own auth, or with `token` (`GH_TOKEN`, which gh prefers). */
async function graphqlByGh(
  query: string,
  vars: Vars,
  opts: GraphOpts,
  token?: string,
): Promise<GraphResult> {
  const result = await runGh(["api", "graphql", "-f", `query=${query}`, ...flags(vars)], {
    signal: opts.signal,
    timeoutMs: opts.timeoutMs ?? GRAPH_TIMEOUT_MS,
    ...(token === undefined ? {} : { env: { GH_TOKEN: token } }),
  });
  const printed = result.ok ? result.value : result.stdout;
  const answer = printed === undefined ? undefined : answerOf(printed);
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

/** `completeChecks` for a Board answer, over the Board's own transport. */
export async function completeBoardChecks(data: unknown, signal?: AbortSignal): Promise<void> {
  await completeChecks(data, async (query) => {
    const result = await graphql(query, {}, { signal });
    return result.ok ? result.value : undefined;
  });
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

const STATUS_KEY = "board/gh-status/v1";
const STATUSES: readonly GhStatus[] = ["ok", "missing", "signed-out"];

/**
 * `check` (gh's status, `gh auth status` at most once a minute: about 0.7 s) that, once it has answered, answers
 * at once with its last status while it checks again behind the answer. With `storage` the last status
 * outlives a restart, and an "ok" from before it answers the first read after it at once. A read that finds gh signed out since
 * still fails as signed out, and the status after says so.
 */
export function knownGhStatus(
  check: (signal?: AbortSignal) => Promise<GhStatus>,
  storage?: Pick<WorkStorage, "get" | "set">,
): (signal?: AbortSignal) => Promise<GhStatus> {
  let known: GhStatus | undefined;
  let saved: GhStatus | undefined;
  const stored = storage
    ?.get(STATUS_KEY)
    .then((value) => {
      saved = STATUSES.find((status) => status === value);
      return saved;
    })
    .catch(() => undefined);
  return async (signal) => {
    const checked = check(signal).then((status) => {
      known = status;
      if (storage && status !== saved) {
        saved = status;
        void storage.set(STATUS_KEY, status).catch(() => undefined);
      }
      return status;
    });
    // Only "ok" is trusted across a restart: gh installed or signed in while the plugin was down shows at once.
    if (known === undefined && stored) {
      const kept = await stored;
      if (kept === "ok") known ??= kept;
    }
    if (known === undefined) return checked;
    checked.catch(() => undefined);
    return known;
  };
}
