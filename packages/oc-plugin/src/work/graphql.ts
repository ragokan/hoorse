// One GraphQL query per repository for the Work card's live state: every linked ref that needs
// reading plus the current branch's pull request. Pure mapping is separate from the gh call so
// recorded-fixture tests can check every state combination without a process.
import { runGh, type GhFailure, type GhOk } from "./gh";
import { workCache, type Cached } from "./cache";
import {
  WORK_LIMITS,
  type BranchPr,
  type ChecksSummary,
  type LinkKind,
  type LinkState,
  type LinkStateName,
  type MergeState,
  type ReviewState,
} from "./shared";

export interface QueryTarget {
  /** owner/repo, any case. */
  repo: string;
  /** Issue or pull request numbers to read in that repository. */
  numbers: number[];
  /** Head branch whose pull request the work tree's branch row shows. */
  branch?: string;
}

/** One linked ref as the GraphQL answer describes it, with the branches base matching needs. */
export interface LinkReading {
  /** Canonical nameWithOwner#number. */
  ref: string;
  kind: LinkKind;
  state: LinkState;
  headBranch: string | null;
  baseBranch: string | null;
}

export interface RepoReading {
  links: LinkReading[];
  branchPr: BranchPr | null;
}

export const REF_FIELDS = [
  "__typename",
  "... on Issue { title url state }",
  "... on PullRequest {",
  "  title url state isDraft merged reviewDecision mergeStateStatus mergeable baseRefName headRefName",
  "  statusCheckRollup { contexts(first: 100) { nodes { __typename ... on CheckRun { name status conclusion } ... on StatusContext { context state } } } }",
  "}",
].join(" ");

const PR_FIELDS = [
  "number title url state isDraft merged reviewDecision mergeStateStatus mergeable baseRefName headRefName",
  "statusCheckRollup { contexts(first: 100) { nodes { __typename ... on CheckRun { name status conclusion } ... on StatusContext { context state } } } }",
].join(" ");

function quote(value: string): string {
  return JSON.stringify(value);
}

/** The `gh api graphql` query text for one repository. Numbers must be positive integers. */
export function buildWorkQuery(target: QueryTarget): string {
  const slash = target.repo.indexOf("/");
  const owner = slash > 0 ? target.repo.slice(0, slash) : target.repo;
  const name = slash > 0 ? target.repo.slice(slash + 1) : "";
  const fields = target.numbers.map(
    (number, index) => `r${index}: issueOrPullRequest(number: ${number}) { ${REF_FIELDS} }`,
  );
  if (target.branch !== undefined) {
    fields.push(
      `pr: pullRequests(headRefName: ${quote(target.branch)}, first: 1, states: [OPEN, MERGED], orderBy: { field: CREATED_AT, direction: DESC }) { nodes { ${PR_FIELDS} } }`,
    );
  }
  return `query { repository(owner: ${quote(owner)}, name: ${quote(name)}) { nameWithOwner ${fields.join(" ")} } }`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** A title within WORK_LIMITS.title characters, marked with an ellipsis when cut. */
function clipTitle(value: string | null): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const points = Array.from(trimmed);
  if (points.length <= WORK_LIMITS.title) return trimmed;
  return `${points
    .slice(0, WORK_LIMITS.title - 1)
    .join("")
    .trimEnd()}…`;
}

function linkedStateName(node: Record<string, unknown>): LinkStateName {
  if (node.merged === true || text(node.state)?.toUpperCase() === "MERGED") return "merged";
  if (node.isDraft === true) return "draft";
  if (text(node.state)?.toUpperCase() === "CLOSED") return "closed";
  return "open";
}

const PASS_CONCLUSIONS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const FAIL_CONCLUSIONS = new Set([
  "FAILURE",
  "ERROR",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "STALE",
]);
const PENDING_STATES = new Set(["QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED", "PENDING"]);

interface CheckTally {
  total: number;
  passed: number;
  failed: boolean;
  pending: boolean;
  failedNames: string[];
}

function addCheckRun(tally: CheckTally, node: Record<string, unknown>) {
  const conclusion = text(node.conclusion)?.toUpperCase() ?? null;
  const status = text(node.status)?.toUpperCase() ?? null;
  if (conclusion !== null && PASS_CONCLUSIONS.has(conclusion)) {
    tally.passed++;
    return;
  }
  if (conclusion !== null && FAIL_CONCLUSIONS.has(conclusion)) {
    tally.failed = true;
    const name = text(node.name) ?? text(node.context);
    if (name) tally.failedNames.push(name);
    return;
  }
  // A completed check with a conclusion this plugin does not know is not a pass.
  if (conclusion === null || status === null || PENDING_STATES.has(status)) tally.pending = true;
}

function addStatusContext(tally: CheckTally, node: Record<string, unknown>) {
  const state = text(node.state)?.toUpperCase() ?? null;
  if (state === "SUCCESS") {
    tally.passed++;
    return;
  }
  if (state !== null && FAIL_CONCLUSIONS.has(state)) {
    tally.failed = true;
    const name = text(node.context) ?? text(node.name);
    if (name) tally.failedNames.push(name);
    return;
  }
  tally.pending = true;
}

/** Summarise `statusCheckRollup.contexts.nodes`. Undefined when there are no checks. */
export function summarizeChecks(nodes: unknown): ChecksSummary | undefined {
  if (!Array.isArray(nodes)) return undefined;
  const tally: CheckTally = { total: 0, passed: 0, failed: false, pending: false, failedNames: [] };
  for (const node of nodes) {
    if (!isRecord(node)) continue;
    tally.total++;
    const typename = text(node.__typename);
    const isStatus = typename === "StatusContext" || (typename === null && "state" in node);
    if (isStatus) addStatusContext(tally, node);
    else addCheckRun(tally, node);
  }
  if (tally.total === 0) return undefined;
  let state: ChecksSummary["state"] = "pass";
  if (tally.failed) state = "fail";
  else if (tally.pending) state = "pending";
  const summary: ChecksSummary = { passed: tally.passed, total: tally.total, state };
  if (tally.failed && tally.failedNames.length > 0) summary.failed = tally.failedNames.slice(0, 3);
  return summary;
}

/** Map a GitHub `reviewDecision` to the card's wording. */
export function mapReview(decision: unknown): ReviewState {
  switch (text(decision)?.toUpperCase()) {
    case "APPROVED":
      return "approved";
    case "CHANGES_REQUESTED":
      return "changes";
    case "REVIEW_REQUIRED":
      return "required";
    default:
      return "none";
  }
}

/** Map a pull request's merge state. */
export function mapMerge(
  mergeStateStatus: unknown,
  mergeable: unknown,
  review: ReviewState,
): MergeState {
  switch (text(mergeStateStatus)?.toUpperCase()) {
    case "CLEAN":
      return "ready";
    case "BLOCKED":
      return review === "required" || review === "changes" ? "review" : "checks";
    case "DIRTY":
      return "conflicts";
    case "BEHIND":
      return "behind";
    case "DRAFT":
      return "draft";
    case "UNSTABLE":
      return "checks";
    default:
      break;
  }
  // GitHub leaves mergeStateStatus out while it is still computing; mergeable is all there is then.
  if (!text(mergeStateStatus) && text(mergeable)?.toUpperCase() === "CONFLICTING")
    return "conflicts";
  return "unknown";
}

function checksOf(node: Record<string, unknown>): ChecksSummary | undefined {
  const rollup = node.statusCheckRollup;
  if (!isRecord(rollup)) return undefined;
  const contexts = rollup.contexts;
  if (!isRecord(contexts)) return undefined;
  return summarizeChecks(contexts.nodes);
}

function pullFields(node: Record<string, unknown>, fetched: number): LinkState {
  const review = mapReview(node.reviewDecision);
  const state: LinkState = {
    title: text(node.title) ?? "",
    state: linkedStateName(node),
    url: text(node.url) ?? "",
    review,
    merge: mapMerge(node.mergeStateStatus, node.mergeable, review),
    fetched,
    stale: false,
  };
  const checks = checksOf(node);
  if (checks) state.checks = checks;
  const baseBranch = text(node.baseRefName);
  if (baseBranch) state.base = baseBranch;
  return state;
}

function issueFields(node: Record<string, unknown>, fetched: number): LinkState {
  return {
    title: text(node.title) ?? "",
    state: text(node.state)?.toUpperCase() === "CLOSED" ? "closed" : "open",
    url: text(node.url) ?? "",
    fetched,
    stale: false,
  };
}

function branchPrOf(node: Record<string, unknown>, nameWithOwner: string): BranchPr | null {
  const number = typeof node.number === "number" ? node.number : null;
  const url = text(node.url);
  if (number === null || !url) return null;
  const pr: BranchPr = {
    ref: `${nameWithOwner}#${number}`,
    number,
    state: linkedStateName(node),
    url,
  };
  const title = clipTitle(text(node.title));
  if (title) pr.title = title;
  const checks = checksOf(node);
  if (checks) pr.checks = checks;
  return pr;
}

/**
 * Read a `gh api graphql` answer for one repository. Null means the response could not be used at
 * all (no repository, or GraphQL errors without one); a response where one alias is null simply
 * omits that link, leaving its previous cached value in place.
 */
export function parseRepoResponse(
  body: unknown,
  target: QueryTarget,
  fetched: number,
): RepoReading | null {
  if (!isRecord(body)) return null;
  const data = body.data;
  if (!isRecord(data)) return null;
  const repository = data.repository;
  if (!isRecord(repository)) return null;
  const nameWithOwner = text(repository.nameWithOwner) ?? target.repo;
  const links: LinkReading[] = [];
  target.numbers.forEach((number, index) => {
    const node = repository[`r${index}`];
    if (!isRecord(node)) return;
    const title = text(node.title);
    const url = text(node.url);
    if (!title || !url) return;
    const typename = text(node.__typename);
    const isPr = typename === "PullRequest" || (typename !== "Issue" && "isDraft" in node);
    const ref = `${nameWithOwner}#${number}`;
    if (isPr) {
      links.push({
        ref,
        kind: "pr",
        state: pullFields(node, fetched),
        headBranch: text(node.headRefName),
        baseBranch: text(node.baseRefName),
      });
    } else {
      links.push({
        ref,
        kind: "issue",
        state: issueFields(node, fetched),
        headBranch: null,
        baseBranch: null,
      });
    }
  });
  let branchPr: BranchPr | null = null;
  const prs = repository.pr;
  if (isRecord(prs) && Array.isArray(prs.nodes)) {
    const first = prs.nodes.find((node): node is Record<string, unknown> => isRecord(node));
    if (first) branchPr = branchPrOf(first, nameWithOwner);
  }
  return { links, branchPr };
}

/** The one `gh api graphql` read for a repository. */
export async function queryRepository(
  target: QueryTarget,
  opts: { signal?: AbortSignal; now?: () => number } = {},
): Promise<GhOk<RepoReading> | GhFailure> {
  const numbers = [...new Set(target.numbers.filter((n) => Number.isInteger(n) && n > 0))];
  if (numbers.length === 0 && target.branch === undefined)
    return { ok: true, value: { links: [], branchPr: null } };
  const query = buildWorkQuery({ ...target, numbers });
  const result = await runGh(["api", "graphql", "-f", `query=${query}`], { signal: opts.signal });
  if (!result.ok) return result;
  let body: unknown;
  try {
    body = JSON.parse(result.value);
  } catch {
    return { ok: false, reason: "failed", message: "gh returned an unreadable GitHub response" };
  }
  const reading = parseRepoResponse(body, { ...target, numbers }, (opts.now ?? Date.now)());
  if (!reading) {
    const errors = isRecord(body) && Array.isArray(body.errors) ? body.errors : [];
    const message = errors
      .map((entry) => (isRecord(entry) && text(entry.message)) || "")
      .filter(Boolean)
      .join("; ");
    const missing = /could not resolve to|not found/i.test(message);
    return {
      ok: false,
      reason: missing ? "not-found" : "failed",
      message: missing
        ? "That GitHub repository was not found"
        : message || "GitHub returned an error",
    };
  }
  return { ok: true, value: reading };
}

function repoOf(ref: string): string {
  const at = ref.lastIndexOf("#");
  return (at > 0 ? ref.slice(0, at) : ref).toLowerCase();
}

/**
 * Attach each pull request's base: the ref of another linked pull request in the same repository
 * whose head is its base branch, else the base branch name. Issues pass through unchanged.
 */
export function withBases(readings: readonly LinkReading[]): Map<string, LinkState> {
  const result = new Map<string, LinkState>();
  const heads = new Map<string, string>();
  for (const reading of readings) {
    if (reading.kind === "pr" && reading.headBranch) heads.set(reading.ref, reading.headBranch);
  }
  for (const reading of readings) {
    const state: LinkState = { ...reading.state };
    if (reading.kind === "pr" && reading.baseBranch) {
      let base = reading.baseBranch;
      for (const [ref, head] of heads) {
        if (ref === reading.ref || head !== reading.baseBranch) continue;
        if (repoOf(ref) !== repoOf(reading.ref)) continue;
        base = ref;
        break;
      }
      state.base = base;
    }
    result.set(reading.ref, state);
  }
  return result;
}

// ---- the process-wide cache over the query ----

function repoPart(ref: string): { repo: string; number: number } | null {
  const at = ref.lastIndexOf("#");
  if (at <= 0) return null;
  const number = Number(ref.slice(at + 1));
  const repo = ref.slice(0, at);
  if (!Number.isInteger(number) || number <= 0 || !repo.includes("/")) return null;
  return { repo, number };
}

/** The cache key of one linked ref, shared across sessions and the ref's spelling. */
export function linkCacheKey(ref: string): string | null {
  const parsed = repoPart(ref);
  return parsed ? `link:${parsed.repo.toLowerCase()}#${parsed.number}` : null;
}

/** The cache key of one branch's pull request. */
export function branchCacheKey(repo: string, branch: string): string {
  return `branch:${repo.toLowerCase()}:${branch}`;
}

export interface LiveInput {
  /** Linked refs to read live state for; anything unparseable is ignored. */
  refs: readonly string[];
  /** A branch whose pull request to look up, read in the same query as its repository's refs. */
  branch?: { repo: string; branch: string };
}

export interface LiveAnswer {
  /** Keyed by `linkCacheKey(ref)`. */
  links: Map<string, Cached<LinkReading>>;
  /** Keyed by `branchCacheKey(repo, branch)`; the value is null when there is no pull request. */
  branches: Map<string, Cached<BranchPr | null>>;
}

interface Wanted {
  repo: string;
  numbers: number[];
  branch?: string;
}

/** Read live state through the process-wide cache: one gh query per repository for what is due. */
export async function readLiveState(
  input: LiveInput,
  opts: { now?: () => number } = {},
): Promise<LiveAnswer> {
  const cache = workCache();
  const byKey = new Map<string, { repo: string; number?: number; branch?: string }>();
  const wanted = new Map<string, Wanted>();
  const want = (repo: string): Wanted => {
    const lower = repo.toLowerCase();
    let entry = wanted.get(lower);
    if (!entry) {
      entry = { repo, numbers: [] };
      wanted.set(lower, entry);
    }
    return entry;
  };
  for (const ref of input.refs) {
    const parsed = repoPart(ref);
    if (!parsed) continue;
    const target = want(parsed.repo);
    if (!target.numbers.includes(parsed.number)) target.numbers.push(parsed.number);
    byKey.set(linkCacheKey(ref)!, { repo: parsed.repo, number: parsed.number });
  }
  if (input.branch) {
    const target = want(input.branch.repo);
    target.branch = input.branch.branch;
    byKey.set(branchCacheKey(input.branch.repo, input.branch.branch), {
      repo: input.branch.repo,
      branch: input.branch.branch,
    });
  }
  const keys = [...byKey.keys()];
  const links = new Map<string, Cached<LinkReading>>();
  const branches = new Map<string, Cached<BranchPr | null>>();
  if (keys.length === 0) return { links, branches };
  const read = await cache.read<unknown>(keys, async (missing) => {
    const groups = new Map<string, { repo: string; numbers: number[]; branch?: string }>();
    for (const key of missing) {
      const info = byKey.get(key);
      if (!info) continue;
      const lower = info.repo.toLowerCase();
      const group = groups.get(lower) ?? { repo: info.repo, numbers: [] };
      if (info.number !== undefined) group.numbers.push(info.number);
      if (info.branch !== undefined) group.branch = info.branch;
      groups.set(lower, group);
    }
    // A shared read is not tied to the caller that started it: its own gh timeout bounds it,
    // and a caller that times out stops waiting without cancelling the refresh for the others.
    const results = await Promise.all(
      [...groups.values()].map(async (group) => ({
        group,
        result: await queryRepository(group, { now: opts.now }),
      })),
    );
    const values = new Map<string, unknown>();
    for (const { group, result } of results) {
      if (!result.ok) continue;
      const reading = result.value;
      for (const link of reading.links) {
        const parsed = repoPart(link.ref);
        if (!parsed) continue;
        const key = `link:${group.repo.toLowerCase()}#${parsed.number}`;
        if (byKey.has(key)) values.set(key, link);
      }
      if (group.branch !== undefined) {
        values.set(branchCacheKey(group.repo, group.branch), reading.branchPr);
      }
    }
    return values;
  });
  for (const key of keys) {
    const cached = read.get(key);
    if (!cached) continue;
    if (key.startsWith("link:")) links.set(key, cached as Cached<LinkReading>);
    else branches.set(key, cached as Cached<BranchPr | null>);
  }
  return { links, branches };
}
