// One `gh api graphql` per repository for every watched ref: the fields the Work card's live state
// reads (graphql.ts) plus the comment count, the newest comment's author and the viewer's login.
// Mapping is separate from the process so recorded fixtures can test it.
import { isRecord } from "../shared/record";
import { runGh, type GhFailure, type GhOk } from "./gh";
import {
  completeChecks,
  isProjectScopeError,
  parseRepoResponse,
  queryByGh,
  quote,
  refFields,
  withProjectFallback,
} from "./graphql";
import type { LinkKind } from "./shared";
import {
  readingToSnapshot,
  type ReviewVerdict,
  type WatchNote,
  type WatchSnapshot,
} from "./watch-diff";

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
  /**
   * Numbers the repository answered for with null: the item is gone (deleted, transferred, or no longer
   * visible). A definite miss; never reported for a read that failed or a repository that did not answer.
   */
  missing: number[];
}

// The last changed, not the newest: a bot edits one summary comment for the life of a pull request.
const COMMENTS =
  "comments(last: 10, orderBy: {field: UPDATED_AT, direction: ASC}) { totalCount nodes { id author { login } createdAt updatedAt lastEditedAt } }";
// Every reply to an inline comment is a review, so the viewer's own can fill a short window.
const REVIEWS = "reviews(last: 20) { nodes { id author { login } state submittedAt } }";
const HEAD = "headRefOid";

// The fields graphql.ts reads for a link, plus the comments on both kinds.
const watchFields = (projects: boolean) =>
  `${refFields(projects)} ... on Issue { ${COMMENTS} } ... on PullRequest { ${HEAD} ${COMMENTS} ${REVIEWS} }`;

/** The query text for one repository: `viewer` and one alias per number. Numbers are positive integers. */
export function buildWatchQuery(target: WatchTarget, opts: { projects?: boolean } = {}): string {
  const slash = target.repo.indexOf("/");
  const owner = slash > 0 ? target.repo.slice(0, slash) : target.repo;
  const name = slash > 0 ? target.repo.slice(slash + 1) : "";
  const fields = target.numbers.map(
    (number, index) =>
      `r${index}: issueOrPullRequest(number: ${number}) { ${watchFields(opts.projects ?? true)} }`,
  );
  return `query { viewer { login } repository(owner: ${quote(owner)}, name: ${quote(name)}) { nameWithOwner ${fields.join(" ")} } }`;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function when(value: unknown): number {
  const parsed = Date.parse(text(value) ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
}

const VERDICTS: Partial<Record<string, ReviewVerdict>> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes",
  COMMENTED: "commented",
};

/**
 * A connection's comments, or its submitted reviews when `reviews`; undefined when the answer lacks
 * them, which is not the same as none. A pending review is nobody's yet, and a dismissed one is old.
 */
function notesOf(connection: unknown, reviews: boolean): WatchNote[] | undefined {
  if (!isRecord(connection) || !Array.isArray(connection.nodes)) return undefined;
  return connection.nodes.flatMap((entry): WatchNote[] => {
    if (!isRecord(entry)) return [];
    const id = text(entry.id);
    const verdict = VERDICTS[text(entry.state) ?? ""];
    if (!id || (reviews && !verdict)) return [];
    const made = when(reviews ? entry.submittedAt : entry.createdAt);
    const edited = when(entry.lastEditedAt);
    return [
      {
        id,
        by: isRecord(entry.author) ? text(entry.author.login) : null,
        made,
        at: Math.max(made, when(entry.updatedAt)),
        ...(edited ? { edited } : {}),
        ...(verdict ? { verdict } : {}),
      },
    ];
  });
}

function commentsOf(node: Record<string, unknown>) {
  const comments = node.comments;
  const thread = notesOf(comments, false);
  const count =
    isRecord(comments) && typeof comments.totalCount === "number" ? comments.totalCount : 0;
  const newest = thread?.toSorted((a, b) => a.made - b.made).at(-1);
  return { count, by: newest?.by ?? null, thread };
}

/** When the newest of a pull request's check runs started; undefined without any. */
function lastRun(node: Record<string, unknown>): number | undefined {
  const rollup = node.statusCheckRollup;
  const contexts = isRecord(rollup) ? rollup.contexts : undefined;
  const nodes = isRecord(contexts) && Array.isArray(contexts.nodes) ? contexts.nodes : [];
  let newest: number | undefined;
  for (const entry of nodes) {
    const started = isRecord(entry) ? Date.parse(text(entry.startedAt) ?? "") : Number.NaN;
    if (started > (newest ?? 0)) newest = started;
  }
  return newest;
}

/** The errors GitHub attached to one alias of the answer (by `path`), as plain objects. */
function errorsFor(body: Record<string, unknown>, alias: string): Record<string, unknown>[] {
  const errors = Array.isArray(body.errors) ? body.errors : [];
  return errors.filter(
    (error): error is Record<string, unknown> =>
      isRecord(error) && Array.isArray(error.path) && error.path.includes(alias),
  );
}

/** A null alias is a definite miss unless GitHub says something other than "not found" about it. */
function isMiss(body: Record<string, unknown>, alias: string): boolean {
  const errors = errorsFor(body, alias);
  return (
    errors.length === 0 ||
    errors.some(
      (error) =>
        error.type === "NOT_FOUND" ||
        (typeof error.message === "string" && /could not resolve to/i.test(error.message)),
    )
  );
}

/**
 * Read a `gh api graphql` answer for one repository, a partial one included (gh exits 1 for a GraphQL
 * error and still prints it). Null means the repository did not answer at all; an alias that is null
 * is a miss when GitHub says it was not found, and an alias that is incomplete has no reading.
 */
export function parseWatchResponse(
  body: unknown,
  target: WatchTarget,
  unread?: ReadonlySet<Record<string, unknown>>,
): RepoWatchReading | null {
  if (!isRecord(body) || !isRecord(body.data)) return null;
  const repository = body.data.repository;
  if (!isRecord(repository)) return null;
  const viewer = isRecord(body.data.viewer) ? text(body.data.viewer.login) : null;
  const nameWithOwner = text(repository.nameWithOwner) ?? target.repo;
  const readings: WatchReading[] = [];
  const missing: number[] = [];
  target.numbers.forEach((number, index) => {
    const alias = `r${index}`;
    const node = repository[alias];
    if (node === null && isMiss(body, alias)) missing.push(number);
    // Checks half read would look finished: no reading this time.
    if (!isRecord(node) || unread?.has(node)) return;
    // graphql.ts maps one alias per number: hand it this one as its only alias.
    const mapped = parseRepoResponse(
      { data: { repository: { nameWithOwner, r0: node } } },
      { repo: target.repo, numbers: [number] },
      0,
    )?.links[0];
    if (!mapped) return;
    const { count, by, thread } = commentsOf(node);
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
        thread,
        reviews: notesOf(node.reviews, true),
        head: text(node.headRefOid) ?? undefined,
        ran: lastRun(node),
      }),
    });
  });
  return { viewer, readings, missing };
}

function failure(reason: GhFailure["reason"], message: string): GhFailure {
  return { ok: false, reason, message };
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/**
 * The one `gh api graphql` read for a repository: the whole answer, or the partial one gh printed
 * before it exited non-zero. A read that gave no usable data (a transport failure, a repository that
 * does not exist) is a single failure; nothing fans out into more reads.
 */
export async function queryWatchRepository(
  target: WatchTarget,
  opts: { signal?: AbortSignal } = {},
): Promise<GhOk<RepoWatchReading> | GhFailure> {
  const numbers = [...new Set(target.numbers.filter((n) => Number.isInteger(n) && n > 0))];
  if (numbers.length === 0) return { ok: true, value: { viewer: null, readings: [], missing: [] } };
  const clean = { repo: target.repo, numbers };
  const result = await withProjectFallback(
    (projects) =>
      runGh(["api", "graphql", "-f", `query=${buildWatchQuery(clean, { projects })}`], {
        signal: opts.signal,
      }),
    (answer) => {
      const printed = answer.ok ? answer.value : answer.stdout;
      return printed !== undefined && isProjectScopeError(parseJson(printed));
    },
  );
  const printed = result.ok ? result.value : result.stdout;
  const body = printed === undefined ? undefined : parseJson(printed);
  const unread = await completeChecks(body, (query) => queryByGh(query, opts.signal));
  const reading = parseWatchResponse(body, clean, unread);
  if (reading) return { ok: true, value: reading };
  if (!result.ok) return result;
  if (body === undefined) return failure("failed", "gh returned an unreadable GitHub response");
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
 * When GitHub's spent GraphQL budget returns (epoch ms), from `rate_limit`, which costs none of it;
 * undefined while any is left.
 */
export async function rateLimitReset(signal?: AbortSignal): Promise<number | undefined> {
  const result = await runGh(["api", "rate_limit"], { signal });
  const body = result.ok ? parseJson(result.value) : undefined;
  const resources = isRecord(body) && isRecord(body.resources) ? body.resources : undefined;
  const graphql = isRecord(resources?.graphql) ? resources.graphql : undefined;
  if (graphql?.remaining !== 0 || typeof graphql.reset !== "number") return undefined;
  return graphql.reset * 1000;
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
  /** By `refKey(ref)`: refs whose repository answered with null for them. Counted as misses. */
  missing: Set<string>;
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
    missing: new Set(),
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
      for (const number of result.value.missing)
        read.missing.add(refKey(`${target.repo}#${number}`));
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  return read;
}
