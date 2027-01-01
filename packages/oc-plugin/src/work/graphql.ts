// One GraphQL query per repository for the Work card's live state: every linked ref that needs
// reading. Pure mapping is separate from the gh call so
// recorded-fixture tests can check every state combination without a process.
import { isRecord } from "../shared/record";
import { runGh, type GhFailure, type GhOk } from "./gh";
import { workCache, type Cached } from "./cache";
import {
  WORK_LIMITS,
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
}

// The item's place on a GitHub Projects (v2) board. Reading it needs the token's `read:project` scope;
// without it GitHub fails the field, so a read leaves it out once it has seen that (`projectsReadable`).
export const PROJECT_FIELDS =
  'projectItems(first: 5) { nodes { project { title } fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name color } } } }';

const CHECK_RUN =
  "name status conclusion startedAt checkSuite { workflowRun { event workflow { name } } }";

/** A commit's checks, a hundred a page from `after`; `detail` adds what the item page lists. */
export function checksField(detail = false, after?: string): string {
  const run = detail ? `${CHECK_RUN} completedAt detailsUrl` : CHECK_RUN;
  const status = detail ? "context state targetUrl" : "context state";
  const cursor = after === undefined ? "" : `, after: ${quote(after)}`;
  return `statusCheckRollup { contexts(first: 100${cursor}) { pageInfo { hasNextPage endCursor } nodes { __typename ... on CheckRun { ${run} } ... on StatusContext { ${status} } } } }`;
}

/** The fields of one linked ref, with or without its project Status. */
export function refFields(projects = true): string {
  const board = projects ? PROJECT_FIELDS : "";
  return [
    "__typename",
    `... on Issue { title url state ${board} }`,
    "... on PullRequest {",
    // The id is what the pages of checks past the first are read by.
    `  id title url state isDraft merged reviewDecision mergeStateStatus mergeable baseRefName headRefName ${board}`,
    `  ${checksField()}`,
    "}",
  ].join(" ");
}

export const REF_FIELDS = refFields();

// ---- the project scope ----

/** How long a read leaves the project fields out after GitHub refused them for a missing scope. */
export const PROJECT_DENIED_MS = 10 * 60_000;
const deniedKey = Symbol.for("opencode-improved.work.project-denied.v1");
const globals = globalThis as typeof globalThis & { [deniedKey]?: number };

/** Whether reads ask for project Status: until GitHub refuses it, and again ten minutes after. */
export function projectsReadable(now: number = Date.now()): boolean {
  const until = globals[deniedKey];
  return until === undefined || now >= until;
}

/** Whether an answer says the token lacks the scope the project fields need. */
export function isProjectScopeError(body: unknown): boolean {
  if (!isRecord(body) || !Array.isArray(body.errors)) return false;
  return body.errors.some((error) => {
    if (!isRecord(error)) return false;
    const message = text(error.message) ?? "";
    const project =
      (Array.isArray(error.path) && error.path.includes("projectItems")) ||
      /project/i.test(message);
    return project && (error.type === "INSUFFICIENT_SCOPES" || /scopes?\b/i.test(message));
  });
}

/**
 * Run a read with the project fields; when the answer says the token cannot read them, remember that
 * for ten minutes and run it once more without. The only read that is ever repeated.
 */
export async function withProjectFallback<R>(
  run: (projects: boolean) => Promise<R>,
  refused: (answer: R) => boolean,
  now: () => number = Date.now,
): Promise<R> {
  if (!projectsReadable(now())) return run(false);
  const answer = await run(true);
  if (!refused(answer)) return answer;
  globals[deniedKey] = now() + PROJECT_DENIED_MS;
  return run(false);
}

/** Forget a refusal (tests). */
export function resetProjectScope() {
  delete globals[deniedKey];
}

export function quote(value: string): string {
  return JSON.stringify(value);
}

/** The `gh api graphql` query text for one repository. Numbers must be positive integers. */
export function buildWorkQuery(target: QueryTarget, opts: { projects?: boolean } = {}): string {
  const slash = target.repo.indexOf("/");
  const owner = slash > 0 ? target.repo.slice(0, slash) : target.repo;
  const name = slash > 0 ? target.repo.slice(slash + 1) : "";
  const fields = target.numbers.map(
    (number, index) =>
      `r${index}: issueOrPullRequest(number: ${number}) { ${refFields(opts.projects ?? true)} }`,
  );
  return `query { repository(owner: ${quote(owner)}, name: ${quote(name)}) { nameWithOwner ${fields.join(" ")} } }`;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** A title within WORK_LIMITS.title characters, marked with an ellipsis when cut. */
export function clipTitle(value: string | null): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const points = Array.from(trimmed);
  if (points.length <= WORK_LIMITS.title) return trimmed;
  return `${points
    .slice(0, WORK_LIMITS.title - 1)
    .join("")
    .trimEnd()}…`;
}

export function linkedStateName(node: Record<string, unknown>): LinkStateName {
  if (node.merged === true || text(node.state)?.toUpperCase() === "MERGED") return "merged";
  // Closed first: GitHub keeps a closed draft's draft flag.
  if (text(node.state)?.toUpperCase() === "CLOSED") return "closed";
  return node.isDraft === true ? "draft" : "open";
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
  failedCount: number;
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
    tally.failedCount++;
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
    tally.failedCount++;
    const name = text(node.context) ?? text(node.name);
    if (name) tally.failedNames.push(name);
    return;
  }
  tally.pending = true;
}

/** When a run started; one that waits to start has no time yet, and is the newest there is. */
function startOf(node: Record<string, unknown>): number {
  const started = Date.parse(text(node.startedAt) ?? "");
  if (!Number.isNaN(started)) return started;
  return text(node.status)?.toUpperCase() === "COMPLETED" ? 0 : Number.POSITIVE_INFINITY;
}

/** The name, workflow and event of a check run; null for a status, which GitHub lists once. */
function runKey(node: Record<string, unknown>): string | null {
  const name = text(node.name);
  if (!name || node.__typename === "StatusContext") return null;
  const suite = isRecord(node.checkSuite) ? node.checkSuite.workflowRun : undefined;
  const run = isRecord(suite) ? suite : {};
  const workflow = isRecord(run.workflow) ? text(run.workflow.name) : null;
  return JSON.stringify([name, workflow, text(run.event)]);
}

/**
 * A commit keeps every check run, so one that a newer run replaced (a re-triggered workflow cancels
 * the old one) is still listed. Only the newest of each name, workflow and event counts, as
 * `gh pr checks` has it.
 */
export function latestRuns(nodes: readonly unknown[]): Record<string, unknown>[] {
  const runs: Record<string, unknown>[] = [];
  const places = new Map<string, number>();
  for (const node of nodes) {
    if (!isRecord(node)) continue;
    const key = runKey(node);
    const place = key === null ? undefined : places.get(key);
    if (place === undefined) {
      if (key !== null) places.set(key, runs.length);
      runs.push(node);
    } else if (startOf(node) >= startOf(runs[place])) runs[place] = node;
  }
  return runs;
}

/** Summarise `statusCheckRollup.contexts.nodes`. Undefined when there are no checks. */
export function summarizeChecks(nodes: unknown): ChecksSummary | undefined {
  if (!Array.isArray(nodes)) return undefined;
  const tally: CheckTally = {
    total: 0,
    passed: 0,
    failed: false,
    pending: false,
    failedCount: 0,
    failedNames: [],
  };
  for (const node of latestRuns(nodes)) {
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
  if (tally.failed) summary.failing = tally.failedCount;
  if (tally.failed && tally.failedNames.length > 0) summary.failed = tally.failedNames.slice(0, 3);
  return summary;
}

// ---- the checks a first answer leaves out ----

/** Pages of one pull request's checks followed: no commit holds more than a thousand. */
const CHECK_PAGES = 10;
/** How many pull requests one follow-up query asks. */
const CHECK_BATCH = 20;

interface ShortChecks {
  node: Record<string, unknown>;
  id: string;
  contexts: Record<string, unknown>;
  after: string | undefined;
  runs: unknown[];
  /** Read by counts: those stand when the names can't be read. */
  counted: boolean;
}

function nextPage(contexts: Record<string, unknown>): string | undefined {
  const page = isRecord(contexts.pageInfo) ? contexts.pageInfo : {};
  return page.hasNextPage === true ? (text(page.endCursor) ?? undefined) : undefined;
}

/** A pull request node whose checks need another read: more pages, or counts with a cancelled run. */
function shortChecks(node: Record<string, unknown>): ShortChecks | null {
  const rollup = node.statusCheckRollup;
  const contexts = isRecord(rollup) ? rollup.contexts : undefined;
  const id = text(node.id);
  if (!id || !isRecord(contexts)) return null;
  const after = nextPage(contexts);
  if (after !== undefined && Array.isArray(contexts.nodes))
    return { node, id, contexts, after, runs: [...contexts.nodes], counted: false };
  // A replaced run is a cancelled one, and counts can't tell it from a failure.
  const counts = contexts.checkRunCountsByState;
  const cancelled =
    Array.isArray(counts) &&
    counts.some((entry) => isRecord(entry) && entry.state === "CANCELLED" && Number(entry.count));
  return cancelled ? { node, id, contexts, after: undefined, runs: [], counted: true } : null;
}

function findShort(value: unknown, found: ShortChecks[]) {
  if (Array.isArray(value)) for (const entry of value) findShort(entry, found);
  if (!isRecord(value)) return;
  const short = shortChecks(value);
  if (short) found.push(short);
  else for (const entry of Object.values(value)) findShort(entry, found);
}

/**
 * Read the checks an answer left out into its own pull request nodes: the pages past the first
 * hundred, and the names behind counts that include a cancelled run. `send` runs one query and gives
 * its parsed answer. A node whose later pages can't be read loses its checks, rather than pass on
 * the first hundred alone, and is returned.
 */
export async function completeChecks(
  answer: unknown,
  send: (query: string) => Promise<unknown>,
): Promise<Set<Record<string, unknown>>> {
  const unread = new Set<Record<string, unknown>>();
  let left: ShortChecks[] = [];
  findShort(answer, left);
  for (let page = 1; left.length > 0; page++) {
    const more: ShortChecks[] = [];
    for (let at = 0; at < left.length; at += CHECK_BATCH) {
      const batch = left.slice(at, at + CHECK_BATCH);
      const fields = batch.map(
        (short, index) =>
          `p${index}: node(id: ${quote(short.id)}) { ... on PullRequest { ${checksField(true, short.after)} } }`,
      );
      const body = await send(`query MoreChecks { ${fields.join(" ")} }`);
      const data = isRecord(body) && isRecord(body.data) ? body.data : {};
      batch.forEach((short, index) => {
        const node = data[`p${index}`];
        const rollup = isRecord(node) ? node.statusCheckRollup : undefined;
        const contexts = isRecord(rollup) ? rollup.contexts : undefined;
        if (!isRecord(contexts) || !Array.isArray(contexts.nodes)) {
          if (short.counted) return;
          delete short.node.statusCheckRollup;
          unread.add(short.node);
          return;
        }
        short.runs.push(...contexts.nodes);
        const after = nextPage(contexts);
        if (after !== undefined && page < CHECK_PAGES) more.push({ ...short, after });
        else {
          short.contexts.nodes = short.runs;
          delete short.contexts.pageInfo;
        }
      });
    }
    left = more;
  }
  return unread;
}

/** One query through gh, for a follow-up read; undefined when it gave no answer. */
export async function queryByGh(query: string, signal?: AbortSignal): Promise<unknown> {
  const result = await runGh(["api", "graphql", "-f", `query=${query}`], { signal });
  if (!result.ok) return undefined;
  try {
    return JSON.parse(result.value);
  } catch {
    return undefined;
  }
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

export function checksOf(node: Record<string, unknown>): ChecksSummary | undefined {
  const rollup = node.statusCheckRollup;
  if (!isRecord(rollup)) return undefined;
  const contexts = rollup.contexts;
  if (!isRecord(contexts)) return undefined;
  return summarizeChecks(contexts.nodes);
}

/** A project Status or board title on one line, within 60 characters. */
function boardText(value: string | null): string | null {
  const flat = value?.replace(/\s+/g, " ").trim();
  if (!flat) return null;
  const points = Array.from(flat);
  return points.length <= 60 ? flat : `${points.slice(0, 59).join("").trimEnd()}…`;
}

/** The Status of the first project item that has one. Undefined without any (or without the scope). */
export function projectOf(node: Record<string, unknown>): LinkState["project"] {
  const items = node.projectItems;
  if (!isRecord(items) || !Array.isArray(items.nodes)) return undefined;
  for (const item of items.nodes) {
    if (!isRecord(item) || !isRecord(item.fieldValueByName)) continue;
    const status = boardText(text(item.fieldValueByName.name));
    if (!status) continue;
    const title = isRecord(item.project) ? boardText(text(item.project.title)) : null;
    // The option's colour (GRAY … PURPLE) draws the Board's Status dot and the Work card's words.
    const color = text(item.fieldValueByName.color);
    return { status, ...(title ? { title } : {}), ...(color ? { color } : {}) };
  }
  return undefined;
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
  const head = text(node.headRefName);
  if (head) state.head = head;
  const project = projectOf(node);
  if (project) state.project = project;
  return state;
}

function issueFields(node: Record<string, unknown>, fetched: number): LinkState {
  const state: LinkState = {
    title: text(node.title) ?? "",
    state: text(node.state)?.toUpperCase() === "CLOSED" ? "closed" : "open",
    url: text(node.url) ?? "",
    fetched,
    stale: false,
  };
  const project = projectOf(node);
  if (project) state.project = project;
  return state;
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
  unread?: ReadonlySet<Record<string, unknown>>,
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
    if (!isRecord(node) || unread?.has(node)) return;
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
  return { links };
}

/** The one `gh api graphql` read for a repository. */
export async function queryRepository(
  target: QueryTarget,
  opts: { signal?: AbortSignal; now?: () => number } = {},
): Promise<GhOk<RepoReading> | GhFailure> {
  const numbers = [...new Set(target.numbers.filter((n) => Number.isInteger(n) && n > 0))];
  if (numbers.length === 0) return { ok: true, value: { links: [] } };
  const read = (projects: boolean) =>
    runGh(
      ["api", "graphql", "-f", `query=${buildWorkQuery({ ...target, numbers }, { projects })}`],
      {
        signal: opts.signal,
      },
    );
  // gh exits 1 for a GraphQL error and still prints the answer: that is where a refused scope shows.
  const result = await withProjectFallback(
    read,
    (answer) => {
      const printed = answer.ok ? answer.value : answer.stdout;
      if (printed === undefined) return false;
      try {
        return isProjectScopeError(JSON.parse(printed));
      } catch {
        return false;
      }
    },
    opts.now,
  );
  if (!result.ok) return result;
  let body: unknown;
  try {
    body = JSON.parse(result.value);
  } catch {
    return { ok: false, reason: "failed", message: "gh returned an unreadable GitHub response" };
  }
  const unread = await completeChecks(body, (query) => queryByGh(query, opts.signal));
  const reading = parseRepoResponse(body, { ...target, numbers }, (opts.now ?? Date.now)(), unread);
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

/** The repository and number of a stored `owner/repo#n`; null for anything else. */
export function repoPart(ref: string): { repo: string; number: number } | null {
  const at = ref.lastIndexOf("#");
  if (at <= 0) return null;
  const number = Number(ref.slice(at + 1));
  const repo = ref.slice(0, at);
  if (!Number.isInteger(number) || number <= 0 || !/^[^/\s]+\/[^/\s]+$/.test(repo)) return null;
  return { repo, number };
}

/** The cache key of one linked ref, shared across sessions and the ref's spelling. */
export function linkCacheKey(ref: string): string | null {
  const parsed = repoPart(ref);
  return parsed ? `link:${parsed.repo.toLowerCase()}#${parsed.number}` : null;
}

export interface LiveInput {
  /** Linked refs to read live state for; anything unparseable is ignored. */
  refs: readonly string[];
}

export interface LiveAnswer {
  /** Keyed by `linkCacheKey(ref)`. */
  links: Map<string, Cached<LinkReading>>;
}

interface Wanted {
  repo: string;
  numbers: number[];
}

/** Read live state through the process-wide cache: one gh query per repository for what is due. */
export async function readLiveState(
  input: LiveInput,
  opts: { now?: () => number } = {},
): Promise<LiveAnswer> {
  const cache = workCache();
  const byKey = new Map<string, { repo: string; number: number }>();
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
  const keys = [...byKey.keys()];
  const links = new Map<string, Cached<LinkReading>>();
  if (keys.length === 0) return { links };
  const read = await cache.read<LinkReading>(keys, async (missing) => {
    const groups = new Map<string, { repo: string; numbers: number[] }>();
    for (const key of missing) {
      const info = byKey.get(key);
      if (!info) continue;
      const lower = info.repo.toLowerCase();
      const group = groups.get(lower) ?? { repo: info.repo, numbers: [] };
      group.numbers.push(info.number);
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
    const values = new Map<string, LinkReading>();
    for (const { group, result } of results) {
      if (!result.ok) continue;
      const reading = result.value;
      for (const link of reading.links) {
        const parsed = repoPart(link.ref);
        if (!parsed) continue;
        const key = `link:${group.repo.toLowerCase()}#${parsed.number}`;
        if (byKey.has(key)) values.set(key, link);
      }
    }
    return values;
  });
  for (const key of keys) {
    const cached = read.get(key);
    if (cached) links.set(key, cached);
  }
  return { links };
}
