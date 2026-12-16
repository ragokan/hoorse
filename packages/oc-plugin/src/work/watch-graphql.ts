// One `gh api graphql` per repository for every watched ref: the fields the Work card's live state
// reads (graphql.ts) plus the comment count, the newest comment's author and the viewer's login.
// Mapping is separate from the process so recorded fixtures can test it.
import { runGh, type GhFailure, type GhOk } from "./gh";
import { parseRepoResponse } from "./graphql";
import type { LinkKind } from "./shared";
import { readingToSnapshot, type WatchSnapshot } from "./watch-diff";

export interface WatchTarget {
  /** owner/repo, any case. */
  repo: string;
  /** Issue or pull request numbers to read in that repository. */
  numbers: number[];
}

/** One watched ref as GitHub describes it now. */
export interface WatchReading {
  /** Canonical nameWithOwner#number. */
  ref: string;
  number: number;
  kind: LinkKind;
  url: string;
  snapshot: WatchSnapshot;
}

export interface RepoWatchReading {
  /** The login gh is signed in as; null when GitHub gave none. */
  viewer: string | null;
  readings: WatchReading[];
}

const CHECK_NODES =
  "statusCheckRollup { contexts(first: 100) { nodes { __typename ... on CheckRun { name status conclusion } ... on StatusContext { context state } } } }";
const COMMENTS = "comments(last: 1) { totalCount nodes { author { login } } }";

// The same fields graphql.ts reads for a link, plus the comments.
const WATCH_FIELDS = [
  "__typename",
  `... on Issue { title url state ${COMMENTS} }`,
  "... on PullRequest {",
  "  title url state isDraft merged reviewDecision mergeStateStatus mergeable baseRefName headRefName",
  `  ${COMMENTS}`,
  `  ${CHECK_NODES}`,
  "}",
].join(" ");

function quote(value: string): string {
  return JSON.stringify(value);
}

/** The query text for one repository: `viewer` and one alias per number. Numbers are positive integers. */
export function buildWatchQuery(target: WatchTarget): string {
  const slash = target.repo.indexOf("/");
  const owner = slash > 0 ? target.repo.slice(0, slash) : target.repo;
  const name = slash > 0 ? target.repo.slice(slash + 1) : "";
  const fields = target.numbers.map(
    (number, index) => `r${index}: issueOrPullRequest(number: ${number}) { ${WATCH_FIELDS} }`,
  );
  return `query { viewer { login } repository(owner: ${quote(owner)}, name: ${quote(name)}) { nameWithOwner ${fields.join(" ")} } }`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function commentsOf(node: Record<string, unknown>): { count: number; by: string | null } {
  const comments = node.comments;
  if (!isRecord(comments)) return { count: 0, by: null };
  const count = typeof comments.totalCount === "number" ? comments.totalCount : 0;
  const newest = Array.isArray(comments.nodes) ? comments.nodes.at(-1) : undefined;
  const author = isRecord(newest) && isRecord(newest.author) ? text(newest.author.login) : null;
  return { count, by: author };
}

/**
 * Read a `gh api graphql` answer for one repository. Null means the answer could not be used at all
 * (no repository); an alias that is null or incomplete simply has no reading.
 */
export function parseWatchResponse(body: unknown, target: WatchTarget): RepoWatchReading | null {
  if (!isRecord(body) || !isRecord(body.data)) return null;
  const repository = body.data.repository;
  if (!isRecord(repository)) return null;
  const viewer = isRecord(body.data.viewer) ? text(body.data.viewer.login) : null;
  const nameWithOwner = text(repository.nameWithOwner) ?? target.repo;
  const readings: WatchReading[] = [];
  target.numbers.forEach((number, index) => {
    const node = repository[`r${index}`];
    if (!isRecord(node)) return;
    // graphql.ts maps one alias per number: hand it this one as its only alias.
    const mapped = parseRepoResponse(
      { data: { repository: { nameWithOwner, r0: node } } },
      { repo: target.repo, numbers: [number] },
      0,
    )?.links[0];
    if (!mapped) return;
    const { count, by } = commentsOf(node);
    readings.push({
      ref: mapped.ref,
      number,
      kind: mapped.kind,
      url: mapped.state.url,
      snapshot: readingToSnapshot({
        kind: mapped.kind,
        state: mapped.state,
        comments: count,
        lastCommentBy: by,
      }),
    });
  });
  return { viewer, readings };
}

function failure(reason: GhFailure["reason"], message: string): GhFailure {
  return { ok: false, reason, message };
}

async function queryOnce(
  target: WatchTarget,
  signal: AbortSignal | undefined,
): Promise<GhOk<RepoWatchReading> | GhFailure> {
  const result = await runGh(["api", "graphql", "-f", `query=${buildWatchQuery(target)}`], {
    signal,
  });
  if (!result.ok) return result;
  let body: unknown;
  try {
    body = JSON.parse(result.value);
  } catch {
    return failure("failed", "gh returned an unreadable GitHub response");
  }
  const reading = parseWatchResponse(body, target);
  if (reading) return { ok: true, value: reading };
  const errors = isRecord(body) && Array.isArray(body.errors) ? body.errors : [];
  const message = errors
    .map((entry) => (isRecord(entry) ? (text(entry.message) ?? "") : ""))
    .filter(Boolean)
    .join("; ");
  if (/could not resolve to|not found/i.test(message))
    return failure("not-found", "That GitHub repository was not found");
  return failure("failed", message || "GitHub returned an error");
}

/**
 * The one `gh api graphql` read for a repository. gh exits non-zero when any alias does not resolve
 * (a deleted issue), which would hide every other ref of the repository; that case alone falls back to
 * one read per ref, so a missing ref costs only itself.
 */
export async function queryWatchRepository(
  target: WatchTarget,
  opts: { signal?: AbortSignal } = {},
): Promise<GhOk<RepoWatchReading> | GhFailure> {
  const numbers = [...new Set(target.numbers.filter((n) => Number.isInteger(n) && n > 0))];
  if (numbers.length === 0) return { ok: true, value: { viewer: null, readings: [] } };
  const first = await queryOnce({ repo: target.repo, numbers }, opts.signal);
  if (first.ok || first.reason !== "not-found" || numbers.length === 1) return first;
  const merged: RepoWatchReading = { viewer: null, readings: [] };
  for (const number of numbers) {
    const one = await queryOnce({ repo: target.repo, numbers: [number] }, opts.signal);
    if (!one.ok) {
      if (one.reason === "not-found") continue;
      return one;
    }
    merged.viewer ??= one.value.viewer;
    merged.readings.push(...one.value.readings);
  }
  return { ok: true, value: merged };
}

export function refKey(ref: string): string {
  return ref.toLowerCase();
}

function split(ref: string): { repo: string; number: number } | null {
  const at = ref.lastIndexOf("#");
  if (at <= 0) return null;
  const number = Number(ref.slice(at + 1));
  const repo = ref.slice(0, at);
  if (!Number.isInteger(number) || number <= 0 || !/^[^/\s]+\/[^/\s]+$/.test(repo)) return null;
  return { repo, number };
}

export interface WatchedRead {
  /** By `refKey(ref)`; a ref GitHub did not answer for is absent. */
  readings: Map<string, WatchReading>;
  /** The signed-in login, from the first repository that answered. */
  viewer: string | null;
  /** Repositories asked. */
  attempted: number;
  /** Repositories whose read failed for a reason other than "not found". */
  failures: GhFailure[];
}

/** How many repositories are read at once. */
const CONCURRENCY = 4;

/**
 * Read every distinct ref with one `gh api graphql` per repository. A repository's failure leaves its
 * refs without a reading and is reported; the others are unaffected.
 */
export async function readWatched(
  refs: Iterable<string>,
  opts: {
    signal?: AbortSignal;
    query?: (
      target: WatchTarget,
      signal?: AbortSignal,
    ) => Promise<GhOk<RepoWatchReading> | GhFailure>;
  } = {},
): Promise<WatchedRead> {
  const query = opts.query ?? ((target, signal) => queryWatchRepository(target, { signal }));
  const byRepo = new Map<string, WatchTarget>();
  for (const ref of refs) {
    const parsed = split(ref);
    if (!parsed) continue;
    const key = parsed.repo.toLowerCase();
    const target = byRepo.get(key) ?? { repo: parsed.repo, numbers: [] };
    if (!target.numbers.includes(parsed.number)) target.numbers.push(parsed.number);
    byRepo.set(key, target);
  }
  const read: WatchedRead = {
    readings: new Map(),
    viewer: null,
    attempted: byRepo.size,
    failures: [],
  };
  const queue = [...byRepo.values()];
  const worker = async () => {
    for (let target = queue.shift(); target; target = queue.shift()) {
      const result = await query(target, opts.signal).catch((error: unknown) =>
        failure("failed", error instanceof Error ? error.message : String(error)),
      );
      if (!result.ok) {
        if (result.reason !== "not-found") read.failures.push(result);
        continue;
      }
      read.viewer ??= result.value.viewer;
      for (const reading of result.value.readings) read.readings.set(refKey(reading.ref), reading);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  return read;
}
