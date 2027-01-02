import { isRecord } from "../shared/record.js";
import { spawnCapture } from "./spawn.js";
import type { GhStatus, LinkKind, LinkStateName } from "./shared.js";

export interface GhFailure {
  ok: false;
  reason: "missing" | "signed-out" | "not-found" | "failed";
  message: string;
  /**
   * What gh printed to stdout before it exited non-zero, when it printed anything. `gh api graphql`
   * exits 1 for a GraphQL error and still prints the answer, so a partial `data` is here.
   */
  stdout?: string;
  /** Signed out for want of any login for the host. */
  noLogin?: boolean;
}
export interface GhOk<T> {
  ok: true;
  value: T;
}
export type { GhStatus };

const TIMEOUT_MS = 10_000;
const STATUS_TTL_MS = 60_000;
const statusKey = Symbol.for("opencode-improved.work.gh-status.v1");
interface StatusCache {
  status: GhStatus;
  at: number;
}
const globals = globalThis as typeof globalThis & { [statusKey]?: StatusCache };

function failure(reason: GhFailure["reason"], message: string, stdout?: string): GhFailure {
  return { ok: false, reason, message, ...(stdout?.trim() ? { stdout } : {}) };
}

function classify(stderr: string, code: number, stdout: string): GhFailure {
  const lower = stderr.toLowerCase();
  if (lower.includes("not logged in") || lower.includes("gh auth login")) {
    const signedOut = failure("signed-out", "gh isn't signed in on this host");
    // "not logged in(to any accounts on …)" says there is no login at all, not that one failed.
    return lower.includes("not logged in") ? { ...signedOut, noLogin: true } : signedOut;
  }
  if (lower.includes("could not resolve to") || /(^|\D)404(\D|$)/.test(lower))
    return failure("not-found", "That GitHub issue or pull request was not found", stdout);
  const message = stderr.trim();
  return failure("failed", message || `gh exited with code ${code}`, stdout);
}

/**
 * Run `gh` with a timeout. Never throws when gh is missing; maps the usual failures. `env` is merged over
 * the fixed variables below and the process's own, for this child only.
 */
export async function runGh(
  args: string[],
  opts: {
    cwd?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    input?: string;
    env?: Record<string, string>;
  } = {},
): Promise<GhOk<string> | GhFailure> {
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const result = await spawnCapture(["gh", ...args], {
    cwd: opts.cwd,
    env: {
      GH_PROMPT_DISABLED: "1",
      NO_COLOR: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
      GH_PAGER: "cat",
      ...opts.env,
    },
    stdin: opts.input === undefined ? "ignore" : new TextEncoder().encode(opts.input),
    signal: opts.signal,
    timeoutMs,
  });
  switch (result.kind) {
    case "missing":
      return failure("missing", "gh isn't installed on this host");
    case "cancelled":
      return failure("failed", "gh was cancelled");
    case "timeout":
      return failure("failed", `gh timed out after ${timeoutMs}ms`);
    case "error":
      return failure("failed", result.message);
  }
  if (result.code === 0) return { ok: true, value: result.stdout };
  return classify(result.stderr, result.code, result.stdout);
}

/**
 * The status of the login `gh` would use: the active account on the host in use. A bare `auth status`
 * fails for any account on any host, so a token long forgotten would sign the whole machine out.
 */
async function authStatus(signal?: AbortSignal): Promise<GhStatus> {
  const host = process.env.GH_HOST || "github.com";
  const args = ["auth", "status", "--hostname", host];
  let result = await runGh([...args, "--active"], { signal });
  // `--active` came with gh 2.57.
  if (!result.ok && result.message.includes("unknown flag: --active"))
    result = await runGh(args, { signal });
  if (result.ok) return "ok";
  if (result.reason === "missing") return "missing";
  if (result.reason !== "signed-out") return "ok";
  if (result.noLogin) return "signed-out";
  // gh calls a token invalid whenever its check of it fails, offline too. A call that costs no rate
  // limit tells a refused token from a connection that never got there.
  const probe = await runGh(["api", "--hostname", host, "rate_limit"], { signal });
  if (probe.ok) return "ok";
  const refused = probe.reason === "signed-out" || /HTTP 401|bad credentials/i.test(probe.message);
  return refused ? "signed-out" : "ok";
}

/** Whether gh is usable here: "ok" | "missing" | "signed-out"; cached 60 s per process. */
export async function ghStatus(signal?: AbortSignal): Promise<GhStatus> {
  const cached = globals[statusKey];
  if (cached && Date.now() - cached.at < STATUS_TTL_MS) return cached.status;
  const status = await authStatus(signal);
  globals[statusKey] = { status, at: Date.now() };
  return status;
}

/** One error of a GraphQL answer; `path` names the alias it is about. */
export interface GraphError {
  type?: string;
  message: string;
  path?: unknown[];
}
export interface GraphAnswer {
  data: Record<string, unknown> | null;
  errors: GraphError[];
}
export type GraphResult = GhOk<GraphAnswer> | GhFailure;
export type GraphVars = Record<string, string | number | undefined>;

/** Strings go through `-f` (never coerced: an owner named like a number stays text), numbers through `-F`. */
function flags(vars: GraphVars): string[] {
  const args: string[] = [];
  for (const [name, value] of Object.entries(vars)) {
    if (value === undefined) continue;
    args.push(typeof value === "number" ? "-F" : "-f", `${name}=${value}`);
  }
  return args;
}

/** A printed GraphQL answer; undefined when the text is not one. */
export function answerOf(printed: string): GraphAnswer | undefined {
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
        const error: GraphError = { message: entry.message };
        if (typeof entry.type === "string") error.type = entry.type;
        if (Array.isArray(entry.path)) error.path = entry.path;
        return [error];
      })
    : [];
  return data === null && errors.length === 0 ? undefined : { data, errors };
}

/** What an answer's errors say, one line. */
export function errorText(errors: readonly GraphError[]): string {
  return [...new Set(errors.map((error) => error.message.trim()).filter(Boolean))].join("; ");
}

/**
 * `query` with `vars` through `gh api graphql`, with gh's own auth unless `env` gives a token. gh exits 1
 * for a GraphQL error and still prints the answer: that comes back as an answer with `errors`, which each
 * reader decides about.
 */
export async function graphqlByGh(
  query: string,
  vars: GraphVars = {},
  opts: { signal?: AbortSignal; timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<GraphResult> {
  const result = await runGh(["api", "graphql", "-f", `query=${query}`, ...flags(vars)], opts);
  const printed = result.ok ? result.value : result.stdout;
  const answer = printed === undefined ? undefined : answerOf(printed);
  if (answer) return { ok: true, value: answer };
  if (result.ok) return failure("failed", "gh returned an unreadable GitHub response");
  return result;
}

const REF_QUERY = [
  "query WorkRef($owner: String!, $name: String!, $number: Int!) {",
  "  repository(owner: $owner, name: $name) {",
  "    nameWithOwner",
  "    issueOrPullRequest(number: $number) {",
  "      __typename",
  "      ... on Issue { title url state }",
  "      ... on PullRequest { title url state isDraft merged }",
  "    }",
  "  }",
  "}",
].join(" ");

export interface ResolvedRef {
  ref: string;
  kind: LinkKind;
  title: string;
  url: string;
  state: LinkStateName;
}

function pullState(node: { state?: unknown; isDraft?: unknown; merged?: unknown }): LinkStateName {
  const raw = typeof node.state === "string" ? node.state.toUpperCase() : "OPEN";
  if (node.merged === true || raw === "MERGED") return "merged";
  if (raw === "CLOSED") return "closed";
  return node.isDraft === true ? "draft" : "open";
}

function mapResolved(
  ref: { repo: string; number: number },
  data: Record<string, unknown> | null,
): GhOk<ResolvedRef> | GhFailure {
  const repository = data?.repository;
  if (!isRecord(repository) || !isRecord(repository.issueOrPullRequest))
    return failure("not-found", "That GitHub issue or pull request was not found");
  const node = repository.issueOrPullRequest;
  const nameWithOwner =
    typeof repository.nameWithOwner === "string" ? repository.nameWithOwner : ref.repo;
  const kind: LinkKind = node.__typename === "PullRequest" ? "pr" : "issue";
  const title = typeof node.title === "string" ? node.title : "";
  const url = typeof node.url === "string" ? node.url : "";
  if (!title || !url) return failure("failed", "GitHub returned an incomplete response");
  let state: LinkStateName;
  if (kind === "pr") state = pullState(node);
  else
    state =
      typeof node.state === "string" && node.state.toUpperCase() === "CLOSED" ? "closed" : "open";
  return {
    ok: true,
    value: { ref: `${nameWithOwner}#${ref.number}`, kind, title, url, state },
  };
}

/** Read an issue or pull request's canonical ref, kind, title, URL and state through gh. */
export async function resolveRef(
  ref: { repo: string; number: number },
  signal?: AbortSignal,
): Promise<GhOk<ResolvedRef> | GhFailure> {
  const slash = ref.repo.indexOf("/");
  if (slash <= 0) return failure("failed", "That ref is not a GitHub repository");
  const owner = ref.repo.slice(0, slash);
  const name = ref.repo.slice(slash + 1);
  const result = await graphqlByGh(REF_QUERY, { owner, name, number: ref.number }, { signal });
  if (!result.ok) return result;
  const { data, errors } = result.value;
  if (errors.length) {
    const message = errorText(errors);
    if (/could not resolve to|not found/i.test(message))
      return failure("not-found", "That GitHub issue or pull request was not found");
    return failure("failed", message || "GitHub returned an error");
  }
  return mapResolved(ref, data);
}
