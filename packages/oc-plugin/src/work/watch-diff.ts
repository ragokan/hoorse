// Change detection for watched refs: pure, no IO. A reading becomes a snapshot; two snapshots and the
// events a watch subscribes to become the changes worth telling the session about. Contract:
// ~/.local/state/hoorse/work-card/INTERFACES.md section 12.4.
import type { ChecksState, LinkKind, LinkState, ReviewState, WatchEvent } from "./shared";

export type ReviewVerdict = "approved" | "changes" | "commented";

/** A comment or review as a reading saw it: what tells a new one from one already told. */
export interface WatchNote {
  id: string;
  /** The author's login; null when GitHub gave none. */
  by: string | null;
  /** Created or submitted, epoch ms. */
  made: number;
  /** Last changed, epoch ms. */
  at: number;
  /** A comment's last edit, epoch ms. */
  edited?: number;
  /** A review's verdict. */
  verdict?: ReviewVerdict;
}

/** What is kept per watched (session, ref) between polls. */
export interface WatchSnapshot {
  state: "open" | "merged" | "closed";
  checks: ChecksState | null;
  /** Names of failed checks, at most 3 (what graphql.ts keeps). */
  failed: string[];
  review: ReviewState | null;
  /** The item's project Status (GitHub Projects v2); null when it has none or could not be read. */
  status: string | null;
  /** Issue comments on the item (GitHub's `comments.totalCount`) and the newest one's author: not compared, kept for an older plugin after a rollback. */
  comments: number;
  lastCommentBy: string | null;
  /** The comments and reviews last changed. Absent in a snapshot saved before they were kept. */
  thread?: WatchNote[];
  reviews?: WatchNote[];
  /**
   * The check counts of the reading, for the message's `checks passed (9/9)`. Not compared by the
   * diff: only the checks state is.
   */
  passed: number;
  total: number;
  /** A pull request's head commit. Absent in a snapshot saved before it was kept. */
  head?: string;
  /** Checks still running, beside a failure too. Absent in a snapshot saved before it was kept. */
  pending?: number;
  /** When the newest check run of the reading started, epoch ms. */
  ran?: number;
}

/** What `readingToSnapshot` needs of one reading of a watched ref. */
export interface WatchReadingFields {
  kind: LinkKind;
  state: Pick<LinkState, "state" | "checks" | "review" | "project">;
  comments: number;
  lastCommentBy: string | null;
  thread?: WatchNote[];
  reviews?: WatchNote[];
  head?: string;
  ran?: number;
}

/** The changes a poll found, only for the events the watch subscribes to. */
export interface WatchChanges {
  /** The checks state became `pass` or `fail`; `failed` names at most 3 failed checks. */
  checks?: { state: "pass" | "fail"; failed: string[]; passed: number; total: number };
  review?: "approved" | "changes";
  /** The item moved to this project Status (GitHub Projects v2). Never from or to none. */
  status?: string;
  /** `added` new comments by others since the last send; `by` is the newest one's author. */
  comments?: { added: number; by: string | null };
  /** Others' comments edited since the last send. */
  edited?: { count: number; by: string | null };
  /** Others' reviews since the last send; `by` and `verdict` are the newest one's. */
  reviews?: { added: number; by: string | null; verdict?: ReviewVerdict };
  merged?: true;
  closed?: true;
  /** The item could not be read for too many polls in a row: the watch is ending. Not an event; never limited. */
  gone?: true;
}

export type WatchTerminal = "merged" | "closed";

export interface WatchDiff {
  changes: WatchChanges;
  /** The item is merged or closed: the watch ends once its changes (if any) are delivered. */
  terminal: WatchTerminal | null;
}

function count(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function itemState(name: LinkState["state"]): WatchSnapshot["state"] {
  if (name === "merged" || name === "closed") return name;
  return "open";
}

function failedNames(checks: LinkState["checks"]): string[] {
  return checks?.state === "fail" ? [...(checks.failed ?? [])].slice(0, 3) : [];
}

/** What only a pull request's reading keeps, after the counts. */
function pullFields(
  { head, ran }: WatchReadingFields,
  checks: LinkState["checks"],
): Pick<WatchSnapshot, "pending" | "head" | "ran"> {
  return {
    pending: count((checks?.total ?? 0) - (checks?.passed ?? 0) - (checks?.failing ?? 0)),
    ...(head ? { head } : {}),
    ...(ran ? { ran } : {}),
  };
}

/** The snapshot of one reading. A draft pull request is open; an issue has no checks or review. */
export function readingToSnapshot(reading: WatchReadingFields): WatchSnapshot {
  const isPr = reading.kind === "pr";
  const checks = isPr ? reading.state.checks : undefined;
  return {
    state: itemState(reading.state.state),
    checks: checks?.state ?? null,
    failed: failedNames(checks),
    review: isPr ? (reading.state.review ?? null) : null,
    status: reading.state.project?.status ?? null,
    comments: count(reading.comments),
    lastCommentBy: reading.lastCommentBy,
    ...(reading.thread ? { thread: reading.thread } : {}),
    ...(isPr && reading.reviews ? { reviews: reading.reviews } : {}),
    passed: count(checks?.passed ?? 0),
    total: count(checks?.total ?? 0),
    ...(isPr ? pullFields(reading, checks) : {}),
  };
}

function sameLogin(a: string | null, b: string | null): boolean {
  return a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
}

/**
 * The checks a snapshot saw still running. An older one has only counts: what neither passed nor is
 * among the failed names was running, unless the names were cut at 3.
 */
function running(snapshot: WatchSnapshot): number {
  if (snapshot.pending !== undefined) return snapshot.pending;
  const { total, passed, failed } = snapshot;
  return failed.length < 3 ? Math.max(0, total - passed - failed.length) : 0;
}

function headMoved(prev: WatchSnapshot, next: WatchSnapshot): boolean {
  return prev.head !== undefined && next.head !== undefined && prev.head !== next.head;
}

/**
 * The checks result is news: the state became `pass` or `fail`, the checks still running under an
 * earlier report finished, or a new head got its final result. Never `pending` or none. A snapshot
 * without a head can't say it moved: checks started since it was taken (`since`) stand for that.
 */
function checksChange(
  prev: WatchSnapshot,
  next: WatchSnapshot,
  since: number | undefined,
): WatchChanges["checks"] {
  if (next.checks !== "pass" && next.checks !== "fail") return undefined;
  const final = next.pending === 0;
  const settled = final && running(prev) > 0;
  const ranSince =
    prev.head === undefined && since !== undefined && next.ran !== undefined && next.ran > since;
  const anew = final && (headMoved(prev, next) || ranSince);
  if (next.checks === prev.checks && !settled && !anew) return undefined;
  const failed = next.checks === "fail" ? next.failed.slice(0, 3) : [];
  return { state: next.checks, failed, passed: next.passed, total: next.total };
}

/** The review decision became approved or changes requested. */
function reviewChange(prev: WatchSnapshot, next: WatchSnapshot): WatchChanges["review"] {
  if (next.review !== "approved" && next.review !== "changes") return undefined;
  return next.review === prev.review ? undefined : next.review;
}

/** The project Status changed from one Status to another (not from or to none, which is a board or a scope change). */
function statusChange(prev: WatchSnapshot, next: WatchSnapshot): string | undefined {
  if (!prev.status || !next.status) return undefined;
  return prev.status === next.status ? undefined : next.status;
}

/**
 * Others' comments or reviews that `next` shows and `prev` did not: newly made, or edited since. An
 * older one that slid back into the window is neither. A snapshot saved before they were kept is
 * judged by when it was taken (`since`). Newest last.
 */
function news(
  prev: readonly WatchNote[] | undefined,
  next: readonly WatchNote[],
  viewer: string | null,
  since: number | undefined,
): { made: WatchNote[]; edited: WatchNote[] } {
  const seen = new Set(prev?.map((note) => note.id));
  const mark = prev ? Math.max(0, ...prev.map((note) => note.at)) : (since ?? Infinity);
  const made: WatchNote[] = [];
  const edited: WatchNote[] = [];
  for (const note of next) {
    if (sameLogin(note.by, viewer)) continue;
    if (!seen.has(note.id) && note.made >= mark) made.push(note);
    else if ((note.edited ?? 0) > mark) edited.push(note);
  }
  made.sort((a, b) => a.made - b.made);
  edited.sort((a, b) => (a.edited ?? 0) - (b.edited ?? 0));
  return { made, edited };
}

/** Others' new and edited comments; `by` is the newest one's author. */
function commentChanges(
  prev: WatchSnapshot,
  next: WatchSnapshot,
  viewer: string | null,
  since: number | undefined,
): Pick<WatchChanges, "comments" | "edited"> {
  if (!next.thread) return {};
  const { made, edited } = news(prev.thread, next.thread, viewer, since);
  return {
    ...(made.length > 0 ? { comments: { added: made.length, by: made.at(-1)!.by } } : {}),
    ...(edited.length > 0 ? { edited: { count: edited.length, by: edited.at(-1)!.by } } : {}),
  };
}

/** Others' new reviews; the author and verdict are the newest one's. */
function newReviews(
  prev: WatchSnapshot,
  next: WatchSnapshot,
  viewer: string | null,
  since: number | undefined,
): WatchChanges["reviews"] {
  if (!next.reviews) return undefined;
  const { made } = news(prev.reviews, next.reviews, viewer, since);
  const newest = made.at(-1);
  if (!newest) return undefined;
  const { by, verdict } = newest;
  return { added: made.length, by, ...(verdict ? { verdict } : {}) };
}

/**
 * What changed from `prev` to `next` for the subscribed events. The first reading of an entry
 * (`prev` null) is its baseline and reports nothing. A merged or closed item is terminal whatever
 * the subscription was, and even on its baseline: the watch ends, with or without a message.
 */
export function diffSnapshots(
  prev: WatchSnapshot | null,
  next: WatchSnapshot,
  subscribed: readonly WatchEvent[],
  viewer: string | null,
  since?: number,
): WatchDiff {
  const terminal = next.state === "open" ? null : next.state;
  const changes: WatchChanges = {};
  if (!prev) return { changes, terminal };
  const wants = (event: WatchEvent) => subscribed.includes(event);

  const checks = wants("checks") ? checksChange(prev, next, since) : undefined;
  if (checks) changes.checks = checks;
  const review = wants("review") ? reviewChange(prev, next) : undefined;
  if (review) changes.review = review;
  // A project Status change rides on `review` for a pull request and on `comment` for an issue (an
  // issue cannot watch `review`, so either one subscribes).
  const status = wants("review") || wants("comment") ? statusChange(prev, next) : undefined;
  if (status) changes.status = status;
  if (wants("comment")) Object.assign(changes, commentChanges(prev, next, viewer, since));
  const reviews = wants("review") ? newReviews(prev, next, viewer, since) : undefined;
  if (reviews) changes.reviews = reviews;
  if (wants("merge") && prev.state !== "merged" && next.state === "merged") changes.merged = true;
  if (wants("close") && prev.state !== "closed" && next.state === "closed") changes.closed = true;
  return { changes, terminal };
}

/**
 * The changes still waiting for the send window, without a checks result the pull request has moved
 * past: it has a new head, or the same one is running again.
 */
export function stillTrue(
  pending: WatchChanges,
  prev: WatchSnapshot | null,
  next: WatchSnapshot,
): WatchChanges {
  if (!pending.checks || !prev) return pending;
  if (!headMoved(prev, next) && next.checks !== "pending") return pending;
  const { checks: _checks, ...rest } = pending;
  return rest;
}

export function hasChanges(changes: WatchChanges): boolean {
  return (
    changes.checks !== undefined ||
    changes.review !== undefined ||
    changes.status !== undefined ||
    changes.comments !== undefined ||
    changes.edited !== undefined ||
    changes.reviews !== undefined ||
    changes.merged === true ||
    changes.closed === true ||
    changes.gone === true
  );
}

/**
 * Fold a later poll's changes into the ones waiting for the send window. The newest checks state,
 * review decision and project Status replace older ones, new comments add up (the newest author wins), merged and
 * closed stick.
 */
export function mergeChanges(pending: WatchChanges, later: WatchChanges): WatchChanges {
  const merged: WatchChanges = { ...pending };
  if (later.checks) merged.checks = later.checks;
  if (later.review) merged.review = later.review;
  if (later.status) merged.status = later.status;
  if (later.comments)
    merged.comments = {
      added: (pending.comments?.added ?? 0) + later.comments.added,
      by: later.comments.by,
    };
  if (later.edited)
    merged.edited = {
      count: (pending.edited?.count ?? 0) + later.edited.count,
      by: later.edited.by,
    };
  if (later.reviews)
    merged.reviews = {
      ...later.reviews,
      added: (pending.reviews?.added ?? 0) + later.reviews.added,
    };
  if (later.merged) merged.merged = true;
  if (later.closed) merged.closed = true;
  if (later.gone) merged.gone = true;
  return merged;
}

/** The changes limited to the events a watch subscribes to (a watch can be narrowed while some wait). */
export function limitChanges(
  changes: WatchChanges,
  subscribed: readonly WatchEvent[],
): WatchChanges {
  const limited: WatchChanges = {};
  if (changes.checks && subscribed.includes("checks")) limited.checks = changes.checks;
  if (changes.review && subscribed.includes("review")) limited.review = changes.review;
  if (changes.status && (subscribed.includes("review") || subscribed.includes("comment")))
    limited.status = changes.status;
  if (changes.comments && subscribed.includes("comment")) limited.comments = changes.comments;
  if (changes.edited && subscribed.includes("comment")) limited.edited = changes.edited;
  if (changes.reviews && subscribed.includes("review")) limited.reviews = changes.reviews;
  if (changes.merged && subscribed.includes("merge")) limited.merged = true;
  if (changes.closed && subscribed.includes("close")) limited.closed = true;
  // The watch itself is ending: that is told whatever was subscribed.
  if (changes.gone) limited.gone = true;
  return limited;
}
