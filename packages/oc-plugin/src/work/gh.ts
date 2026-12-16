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

function isMissing(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "ENOENT" || (error instanceof Error && /ENOENT/.test(error.message));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function classify(stderr: string, code: number, stdout: string): GhFailure {
  const lower = stderr.toLowerCase();
  if (lower.includes("not logged in") || lower.includes("gh auth login"))
    return failure("signed-out", "gh isn't signed in on this host");
  if (lower.includes("could not resolve to") || /(^|\D)404(\D|$)/.test(lower))
    return failure("not-found", "That GitHub issue or pull request was not found", stdout);
  const message = stderr.trim();
  return failure("failed", message || `gh exited with code ${code}`, stdout);
}

/** Run `gh` with a timeout. Never throws when gh is missing; maps the usual failures. */
export async function runGh(
  args: string[],
  opts: { cwd?: string; signal?: AbortSignal; timeoutMs?: number; input?: string } = {},
): Promise<GhOk<string> | GhFailure> {
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(["gh", ...args], {
      cwd: opts.cwd,
      env: {
        ...process.env,
        GH_PROMPT_DISABLED: "1",
        NO_COLOR: "1",
        GH_NO_UPDATE_NOTIFIER: "1",
        GH_PAGER: "cat",
      },
      stdin: opts.input === undefined ? "ignore" : new TextEncoder().encode(opts.input),
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    if (isMissing(error)) return failure("missing", "gh isn't installed on this host");
    return failure("failed", errorMessage(error));
  }
  const controller = new AbortController();
  const stop = () => {
    try {
      proc.kill();
    } catch {
      // Already gone.
    }
  };
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onCallerAbort = () => controller.abort();
  if (opts.signal?.aborted) controller.abort();
  else opts.signal?.addEventListener("abort", onCallerAbort, { once: true });
  controller.signal.addEventListener("abort", stop, { once: true });
  const stopped = new Promise<"stopped">((resolve) => {
    if (controller.signal.aborted) resolve("stopped");
    else controller.signal.addEventListener("abort", () => resolve("stopped"), { once: true });
  });
  try {
    const settled = await Promise.race([
      Promise.all([
        new Response(proc.stdout as ReadableStream).text(),
        new Response(proc.stderr as ReadableStream).text(),
        proc.exited,
      ]),
      stopped,
    ]);
    if (settled === "stopped") {
      if (opts.signal?.aborted) return failure("failed", "gh was cancelled");
      return failure("failed", `gh timed out after ${timeoutMs}ms`);
    }
    const [stdout, stderr, code] = settled;
    if (code === 0) return { ok: true, value: stdout };
    return classify(stderr, code ?? 1, stdout);
  } catch (error) {
    if (isMissing(error)) return failure("missing", "gh isn't installed on this host");
    if (controller.signal.aborted && !opts.signal?.aborted)
      return failure("failed", `gh timed out after ${timeoutMs}ms`);
    return failure("failed", errorMessage(error));
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onCallerAbort);
  }
}

/** Whether gh is usable here: "ok" | "missing" | "signed-out"; cached 60 s per process. */
export async function ghStatus(signal?: AbortSignal): Promise<GhStatus> {
  const cached = globals[statusKey];
  if (cached && Date.now() - cached.at < STATUS_TTL_MS) return cached.status;
  const result = await runGh(["auth", "status"], { signal });
  let status: GhStatus;
  if (result.ok) status = "ok";
  else if (result.reason === "missing") status = "missing";
  else if (result.reason === "signed-out") status = "signed-out";
  else status = "ok";
  globals[statusKey] = { status, at: Date.now() };
  return status;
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

interface GraphQlRef {
  data?: {
    repository?: {
      nameWithOwner?: unknown;
      issueOrPullRequest?: {
        __typename?: unknown;
        title?: unknown;
        url?: unknown;
        state?: unknown;
        isDraft?: unknown;
        merged?: unknown;
      } | null;
    } | null;
  };
  errors?: { message?: unknown }[];
}

function errorText(parsed: GraphQlRef): string {
  return (parsed.errors ?? [])
    .map((entry) => (typeof entry.message === "string" ? entry.message : ""))
    .join("; ");
}

function pullState(node: { state?: unknown; isDraft?: unknown; merged?: unknown }): LinkStateName {
  const raw = typeof node.state === "string" ? node.state.toUpperCase() : "OPEN";
  if (node.merged === true || raw === "MERGED") return "merged";
  if (node.isDraft === true) return "draft";
  return raw === "CLOSED" ? "closed" : "open";
}

function mapResolved(
  ref: { repo: string; number: number },
  parsed: GraphQlRef,
): GhOk<ResolvedRef> | GhFailure {
  const repository = parsed.data?.repository;
  const node = repository?.issueOrPullRequest;
  if (!repository || !node)
    return failure("not-found", "That GitHub issue or pull request was not found");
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
  const result = await runGh(
    [
      "api",
      "graphql",
      "-f",
      `query=${REF_QUERY}`,
      // Raw strings for owner and name: a repository named like a number must not be coerced.
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${ref.number}`,
    ],
    { signal },
  );
  if (!result.ok) return result;
  let parsed: GraphQlRef;
  try {
    parsed = JSON.parse(result.value) as GraphQlRef;
  } catch {
    return failure("failed", "gh returned an unreadable GitHub response");
  }
  if (parsed.errors?.length) {
    const message = errorText(parsed);
    if (/could not resolve to|not found/i.test(message))
      return failure("not-found", "That GitHub issue or pull request was not found");
    return failure("failed", message || "GitHub returned an error");
  }
  return mapResolved(ref, parsed);
}
