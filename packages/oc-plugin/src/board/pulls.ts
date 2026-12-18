// The Pull requests pipeline (PLAN-v2 §1.6): the open pull requests of a few repositories, each placed in the
// stage that stands between it and merging. The repositories are the saved ones, or, with none saved, derived
// from what the Board already knows: the project's busiest repositories and those of your own open pull requests.
import { isRecord } from "../shared/record";
import type { GhFailure, GhOk } from "../work/gh";
import { quote } from "../work/graphql";
import type { BoardDeps } from "./deps";
import { errorText, ghOf, graphql, hasErrorType, type GraphAnswer } from "./gql";
import { parseItem, parseReviews, text } from "./parse";
import { projectKey } from "./project";
import { pullCardFields } from "./query";
import {
  BOARD,
  boardOwnerAllowed,
  boardOwnerQualifier,
  type BoardItem,
  type BoardPipelinePull,
  type BoardPullRepo,
  type BoardPullsResponse,
  type BoardRepoSource,
  type BoardSources,
  type PullStage,
} from "./shared";
import { boardOwners, ownersKeyPart } from "./env";
import { SUGGEST_CACHE_MS, suggestProject } from "./suggest";

/** How far a pull request is from merging; the first rule that holds wins. */
export function pullStage(item: BoardItem): PullStage {
  if (item.state === "draft") return "draft";
  if (item.review === "changes") return "changes";
  if ((item.checks?.failing ?? 0) > 0 || item.checks?.state === "fail") return "failing";
  if (item.review === "approved") return "approved";
  return "review";
}

// ---- owners (§1.19: boardOwnerAllowed and boardOwnerQualifier, as My work and the project use them) ----

const lower = (value: string) => value.toLowerCase();

/** The owners as the pipeline's key and queries take them: lower case, once each, sorted. */
const ownersOf = (owners: readonly string[] | undefined) =>
  [...new Set((owners ?? []).map(lower))].sort();

export const NOT_IN_OWNERS = "Not in the Board's owners";

// ---- queries ----

/** One call for up to reposPerCall repositories, aliased r0, r1, … in the order given. */
export function pullsQuery(repos: readonly BoardRepoSource[], owners: readonly string[]): string {
  const fields = pullCardFields();
  const order = "orderBy: {field: UPDATED_AT, direction: DESC}";
  const body = repos.map((source, index) => {
    const slash = source.repo.indexOf("/");
    const owner = source.repo.slice(0, slash);
    const name = source.repo.slice(slash + 1);
    if (source.prs === "all")
      return `r${index}: repository(owner: ${quote(owner)}, name: ${quote(name)}) { pullRequests(states: OPEN, first: ${BOARD.pullsFirst}, ${order}) { totalCount nodes { ${fields} } } }`;
    const search = `repo:${source.repo} is:pr is:open author:@me sort:updated-desc${boardOwnerQualifier(owners)}`;
    return `r${index}: search(type: ISSUE, first: ${BOARD.pullsFirst}, query: ${quote(search)}) { issueCount nodes { ... on PullRequest { ${fields} } } }`;
  });
  return `query BoardPulls { viewer { login } ${body.join(" ")} }`;
}

/** The repositories of your open pull requests: one search, a point. */
export function pullReposQuery(owners: readonly string[]): string {
  const search = `is:open is:pr author:@me archived:false${boardOwnerQualifier(owners)}`;
  return `query BoardPullRepos { viewer { login } authored: search(type: ISSUE, first: ${BOARD.searchFirst}, query: ${quote(search)}) { nodes { ... on PullRequest { repository { nameWithOwner } } } } }`;
}

// ---- derived repositories ----

/** How many of the project's repositories a derived list starts with. */
const PROJECT_REPOS = 3;

/** Code-unit order, so a tie ranks the same on every host. */
function compareNames(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}
const byCount = (a: [string, number], b: [string, number]) =>
  b[1] - a[1] || compareNames(a[0], b[0]);

/** Repositories by how many of `repos` name them, most first, then by name; one per repository (any case). */
function ranked(repos: readonly string[]): string[] {
  const tally = new Map<string, [string, number]>();
  for (const repo of repos) {
    const entry = tally.get(lower(repo)) ?? [repo, 0];
    entry[1]++;
    tally.set(lower(repo), entry);
  }
  return [...tally.values()].sort(byCount).map(([repo]) => repo);
}

/** A project reading's items, as far as this needs them: only an "ok" reading has any. */
function projectRepos(value: unknown): string[] | null {
  if (!isRecord(value) || value.kind !== "ok" || !Array.isArray(value.items)) return null;
  return value.items.flatMap((entry) => {
    const item = isRecord(entry) && isRecord(entry.item) ? entry.item : null;
    return item && item.kind !== "draft" && typeof item.repo === "string" ? [item.repo] : [];
  });
}
const isProjectReading = (value: unknown): value is unknown => projectRepos(value) !== null;

async function loadPullRepos(owners: readonly string[]): Promise<GhOk<string[]> | GhFailure> {
  const result = await graphql(pullReposQuery(owners));
  if (!result.ok) return result;
  const search = result.value.data?.authored;
  if (!isRecord(search) || !Array.isArray(search.nodes))
    return {
      ok: false,
      reason: "failed",
      message: errorText(result.value.errors) || "GitHub returned nothing",
    };
  const repos = search.nodes.flatMap((node) =>
    isRecord(node) && isRecord(node.repository) ? (text(node.repository.nameWithOwner) ?? []) : [],
  );
  return { ok: true, value: ranked(repos) };
}

/**
 * The repositories to read when none are saved: the effective project's busiest three from its cached or kept
 * reading (the project is never read for this), then those of your open pull requests not listed yet, to
 * maxRepos. Never stored.
 */
async function deriveRepos(
  deps: BoardDeps,
  sources: BoardSources,
  owners: readonly string[],
): Promise<GhOk<BoardRepoSource[]> | GhFailure> {
  const savedProject =
    sources.project && boardOwnerAllowed(owners, sources.project) ? sources.project : null;
  const [project, yours] = await Promise.all([
    savedProject ?? suggestProject(deps),
    deps.reader.read(`board:pull-repos:${owners.join(",")}`, SUGGEST_CACHE_MS, () =>
      loadPullRepos(owners),
    ),
  ]);
  const reading = project
    ? await deps.reader.peek(projectKey(project), isProjectReading)
    : undefined;
  const fromProject = ranked(
    (projectRepos(reading) ?? []).filter((repo) => boardOwnerAllowed(owners, repo)),
  );
  const repos: BoardRepoSource[] = fromProject
    .slice(0, PROJECT_REPOS)
    .map((repo) => ({ repo, prs: "all" }));
  const listed = new Set(repos.map((entry) => lower(entry.repo)));
  for (const repo of yours.ok ? yours.value : []) {
    if (listed.has(lower(repo)) || !boardOwnerAllowed(owners, repo)) continue;
    listed.add(lower(repo));
    repos.push({ repo, prs: "mine" });
  }
  // Your pull requests' repositories couldn't be read and there is nothing else: that is the answer's error.
  if (!yours.ok && repos.length === 0) return yours.failure;
  return { ok: true, value: repos.slice(0, BOARD.maxRepos) };
}

// ---- the read ----

interface PullsReading {
  login: string | null;
  fetched: number;
  derived: boolean;
  repos: BoardPullRepo[];
}

function isPullsReading(value: unknown): value is PullsReading {
  return (
    isRecord(value) &&
    typeof value.fetched === "number" &&
    typeof value.derived === "boolean" &&
    (value.login === null || typeof value.login === "string") &&
    Array.isArray(value.repos)
  );
}

/** Each call's pages share this budget: the RPC allows 45 s. */
const READ_BUDGET_MS = 40_000;

function nodesOf(value: unknown): Record<string, unknown>[] {
  return isRecord(value) && Array.isArray(value.nodes) ? value.nodes.filter(isRecord) : [];
}

function pipelinePull(
  node: Record<string, unknown>,
  login: string | null,
): BoardPipelinePull | null {
  const item = parseItem(node, login ?? "");
  if (!item || item.kind !== "pr") return null;
  // Only a user is asked by login: a team's slug can be spelled like one.
  const requestedFromYou =
    login !== null &&
    nodesOf(node.reviewRequests).some((request) => {
      const reviewer = isRecord(request.requestedReviewer) ? request.requestedReviewer : null;
      const name = reviewer ? text(reviewer.login) : null;
      return name !== null && lower(name) === lower(login);
    });
  const reviews = parseReviews(node)
    .sort((a, b) => a.submitted - b.submitted)
    .slice(-5);
  return { item, stage: pullStage(item), requestedFromYou, reviews };
}

const emptyRepo = (source: BoardRepoSource, error: string): BoardPullRepo => ({
  ...source,
  open: 0,
  mine: 0,
  truncated: false,
  pulls: [],
  error,
});

/** Why a repository's alias came back empty: GitHub's message that names it, else a plain one. */
function repoError(source: BoardRepoSource, answer: GraphAnswer): string {
  const named = answer.errors.filter((error) => lower(error.message).includes(lower(source.repo)));
  if (hasErrorType(named.length > 0 ? named : answer.errors, "NOT_FOUND"))
    return "Not found or no access";
  return (
    errorText(named) || errorText(answer.errors) || "GitHub returned nothing for this repository"
  );
}

function repoOf(
  source: BoardRepoSource,
  answer: GraphAnswer,
  alias: string,
  login: string | null,
): BoardPullRepo {
  const node = answer.data?.[alias];
  const repository = source.prs === "all" && isRecord(node) ? node.pullRequests : node;
  const connection = isRecord(node) ? repository : null;
  if (!isRecord(connection)) return emptyRepo(source, repoError(source, answer));
  const nodes = nodesOf(connection);
  const counted = source.prs === "all" ? connection.totalCount : connection.issueCount;
  const open = typeof counted === "number" ? counted : nodes.length;
  const pulls = nodes.flatMap((pull) => pipelinePull(pull, login) ?? []);
  const yours = (pull: BoardPipelinePull) =>
    login !== null && pull.item.author !== undefined && lower(pull.item.author) === lower(login);
  return {
    ...source,
    open,
    mine: pulls.filter(yours).length,
    truncated: open > nodes.length,
    pulls,
  };
}

function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < list.length; at += size) out.push(list.slice(at, at + size));
  return out;
}

async function loadPulls(
  deps: BoardDeps,
  sources: BoardSources,
  owners: readonly string[],
): Promise<GhOk<PullsReading> | GhFailure> {
  const derived = sources.repos == null;
  let list: BoardRepoSource[];
  if (sources.repos == null) {
    const found = await deriveRepos(deps, sources, owners);
    if (!found.ok) return found;
    list = found.value;
  } else list = sources.repos;
  const calls = chunks(
    list.filter((source) => boardOwnerAllowed(owners, source.repo)),
    BOARD.reposPerCall,
  );
  const signal = AbortSignal.timeout(READ_BUDGET_MS);
  const results = await Promise.all(
    calls.map((repos) => graphql(pullsQuery(repos, owners), {}, { signal })),
  );
  const failed = results.filter((result): result is GhFailure => !result.ok);
  if (calls.length > 0 && failed.length === calls.length) return failed[0]!;
  let login: string | null = null;
  for (const result of results) {
    const viewer = result.ok ? result.value.data?.viewer : undefined;
    if (isRecord(viewer)) login ??= text(viewer.login);
  }
  const read = new Map<string, BoardPullRepo>();
  calls.forEach((repos, call) => {
    const result = results[call]!;
    repos.forEach((source, index) =>
      read.set(
        lower(source.repo),
        result.ok
          ? repoOf(source, result.value, `r${index}`, login)
          : emptyRepo(source, result.message),
      ),
    );
  });
  const repos = list.map(
    (source) => read.get(lower(source.repo)) ?? emptyRepo(source, NOT_IN_OWNERS),
  );
  return { ok: true, value: { login, fetched: deps.now(), derived, repos } };
}

/**
 * The reading's key: the saved repositories, or the project a derived list starts from, and the owners. A
 * derived list is worked out inside the read, so a kept reading answers at once after a restart.
 */
export function pullsKey(sources: BoardSources, owners: readonly string[]): string {
  const scope =
    sources.repos == null
      ? `derived:${lower(sources.project ?? "")}`
      : sources.repos.map((source) => `${lower(source.repo)}:${source.prs}`).join(",");
  return `board:pulls:${scope}${ownersKeyPart(owners)}`;
}

/**
 * The background refresh's read of the pipeline (§1.18): now, whatever is cached, joining a read already running,
 * under the sources stored now and the host's owners. A kept key made for other sources (changed since) isn't read;
 * the next device read makes the new one.
 */
export async function refreshPulls(deps: BoardDeps, sources: BoardSources, key: string) {
  const owners = ownersOf(await boardOwners());
  if (key !== pullsKey(sources, owners)) return undefined;
  return deps.reader.read(key, BOARD.cacheMs, () => loadPulls(deps, sources, owners), {
    keep: isPullsReading,
    fresh: true,
  });
}

/** `board.pulls`: the repositories' open pull requests, from the cache for a minute and kept across a restart. */
export async function readPulls(
  deps: BoardDeps,
  sources: BoardSources,
  /** `owners`: the host's owners filter (`boardOwners()`, §1.19); `signal`: the request's. */
  opts: { owners?: readonly string[]; signal?: AbortSignal } = {},
): Promise<BoardPullsResponse> {
  const owners = ownersOf(opts.owners);
  const gh = await deps.ghStatus(opts.signal);
  const base = {
    login: null,
    fetched: deps.now(),
    stale: false,
    derived: sources.repos == null,
    repos: [],
  };
  if (gh !== "ok") return { gh, ...base };
  const read = await deps.reader.read(
    pullsKey(sources, owners),
    BOARD.cacheMs,
    () => loadPulls(deps, sources, owners),
    { reuse: true, keep: isPullsReading },
  );
  if (!read.ok) return { gh: ghOf(read.failure), ...base, error: read.failure.message };
  const { login, fetched, derived, repos } = read.value;
  return {
    gh,
    login,
    fetched,
    stale: read.stale,
    derived,
    repos,
    ...(read.failure ? { error: read.failure.message } : {}),
  };
}
