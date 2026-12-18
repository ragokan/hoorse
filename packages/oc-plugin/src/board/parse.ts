// GraphQL nodes to the Board's shapes. Every reader returns what it understood and drops what it didn't:
// a node that can't be read is left out, never thrown on.
import { isRecord } from "../shared/record";
import { checksOf, linkedStateName, mapMerge, mapReview, projectOf } from "../work/graphql";
import type { ChecksSummary, ReviewState } from "../work/shared";
import {
  BOARD,
  type BoardCheck,
  type BoardComment,
  type BoardDraft,
  type BoardItem,
  type BoardItemDetail,
  type BoardItemProject,
  type BoardPrRef,
  type BoardReview,
} from "./shared";

export function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function nodes(value: unknown): Record<string, unknown>[] {
  if (!isRecord(value) || !Array.isArray(value.nodes)) return [];
  return value.nodes.filter(isRecord);
}

function epoch(value: unknown): number | undefined {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? undefined : parsed;
}

function loginOf(actor: unknown): string | undefined {
  return isRecord(actor) ? (text(actor.login) ?? undefined) : undefined;
}

function isBot(actor: unknown): boolean {
  return isRecord(actor) && actor.__typename === "Bot";
}

function refOf(node: Record<string, unknown>): string | null {
  const repo = isRecord(node.repository) ? text(node.repository.nameWithOwner) : null;
  const number = count(node.number);
  return repo && number ? `${repo}#${number}` : null;
}

function same(a: string | undefined, b: string): boolean {
  return a !== undefined && a.toLowerCase() === b.toLowerCase();
}

const COUNTED_PASS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const COUNTED_FAIL = new Set([
  "FAILURE",
  "ERROR",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "STALE",
]);

/** A check summary from `checkRunCountsByState` and `statusContextCountsByState`: counts, no names. */
export function countedChecks(node: Record<string, unknown>): ChecksSummary | undefined {
  const rollup = node.statusCheckRollup;
  const contexts = isRecord(rollup) ? rollup.contexts : undefined;
  if (!isRecord(contexts)) return undefined;
  let total = 0;
  let passed = 0;
  let failing = 0;
  for (const key of ["checkRunCountsByState", "statusContextCountsByState"]) {
    const counts = Array.isArray(contexts[key]) ? contexts[key].filter(isRecord) : [];
    for (const entry of counts) {
      const n = count(entry.count) ?? 0;
      const state = text(entry.state) ?? "";
      total += n;
      if (COUNTED_PASS.has(state) || (key === "statusContextCountsByState" && state === "SUCCESS"))
        passed += n;
      else if (COUNTED_FAIL.has(state)) failing += n;
    }
  }
  if (total === 0) return undefined;
  let state: ChecksSummary["state"] = "pending";
  if (failing > 0) state = "fail";
  else if (passed === total) state = "pass";
  const summary: ChecksSummary = { passed, total, state };
  if (failing > 0) summary.failing = failing;
  return summary;
}

/** The checks of a node read with names (every context) or by counts. */
function checksOfNode(node: Record<string, unknown>): ChecksSummary | undefined {
  return checksOf(node) ?? countedChecks(node);
}

function viewerReview(node: Record<string, unknown>, viewer: string): BoardItem["viewerReview"] {
  for (const review of nodes(node.latestReviews)) {
    if (!same(loginOf(review.author), viewer)) continue;
    switch (text(review.state)) {
      case "APPROVED":
        return "approved";
      case "CHANGES_REQUESTED":
        return "changes";
      case "COMMENTED":
        return "commented";
    }
  }
  return undefined;
}

/** A user's login, or a team as "org/team": a login never holds a "/", so a team is never read as the user named like it. */
function requested(node: Record<string, unknown>): string[] {
  const names: string[] = [];
  for (const request of nodes(node.reviewRequests)) {
    const reviewer = request.requestedReviewer;
    if (!isRecord(reviewer)) continue;
    const name = text(reviewer.login) ?? text(reviewer.combinedSlug);
    if (name) names.push(name);
  }
  return names.slice(0, 5);
}

function closes(node: Record<string, unknown>): string[] {
  return nodes(node.closingIssuesReferences)
    .flatMap((issue) => refOf(issue) ?? [])
    .slice(0, 3);
}

function closedBy(node: Record<string, unknown>): BoardPrRef[] {
  const refs: BoardPrRef[] = [];
  for (const pull of nodes(node.closedByPullRequestsReferences)) {
    const ref = refOf(pull);
    if (!ref) continue;
    const entry: BoardPrRef = { ref, state: linkedStateName(pull) };
    const checks = checksOfNode(pull);
    if (checks) entry.checks = checks;
    const review = mapReview(pull.reviewDecision);
    if (review !== "none") entry.review = review;
    const author = loginOf(pull.author);
    if (author) entry.author = author;
    const title = text(pull.title);
    if (title) entry.title = title;
    const added = count(pull.additions);
    if (added !== undefined) entry.added = added;
    const removed = count(pull.deletions);
    if (removed !== undefined) entry.removed = removed;
    refs.push(entry);
  }
  return refs.slice(0, 3);
}

/** What an issue or pull request node says before the pull request's own fields; null when it isn't one or lacks a row's basics. */
function baseItem(node: Record<string, unknown>): BoardItem | null {
  const pr = node.__typename === "PullRequest";
  if (!pr && node.__typename !== "Issue") return null;
  const ref = refOf(node);
  const title = text(node.title);
  const url = text(node.url);
  const number = count(node.number);
  if (!ref || title === null || !url || !number) return null;
  const state = linkedStateName(node);
  const item: BoardItem = {
    ref,
    kind: pr ? "pr" : "issue",
    number,
    repo: ref.slice(0, ref.lastIndexOf("#")),
    title,
    url,
    state,
    assignees: nodes(node.assignees).flatMap((user) => text(user.login) ?? []),
    labels: nodes(node.labels).flatMap((label) => text(label.name) ?? []),
    comments: isRecord(node.comments) ? (count(node.comments.totalCount) ?? 0) : 0,
    updated: epoch(node.updatedAt) ?? 0,
  };
  const author = loginOf(node.author);
  if (author) item.author = author;
  // A closed item's time: when it merged, else when it closed.
  const closed = state === "merged" ? epoch(node.mergedAt) : epoch(node.closedAt);
  if (closed !== undefined && (state === "merged" || state === "closed")) item.closed = closed;
  const checks = checksOfNode(node);
  if (checks) item.checks = checks;
  const project = projectOf(node);
  if (project) item.project = project;
  return item;
}

/** The fields only a pull request has: review, merge, size, requests, threads and the issues it closes. */
function pullFields(item: BoardItem, node: Record<string, unknown>, viewer: string) {
  const review: ReviewState = mapReview(node.reviewDecision);
  item.review = review;
  // The merge state is slow for GitHub to compute: a read that doesn't ask for it leaves it out.
  if (node.mergeStateStatus !== undefined || node.mergeable !== undefined)
    item.merge = mapMerge(node.mergeStateStatus, node.mergeable, review);
  const added = count(node.additions);
  const removed = count(node.deletions);
  if (added !== undefined) item.added = added;
  if (removed !== undefined) item.removed = removed;
  const wanted = requested(node);
  if (wanted.length > 0) item.requested = wanted;
  const mine = viewerReview(node, viewer);
  if (mine) item.viewerReview = mine;
  const unresolved = nodes(node.reviewThreads).filter((thread) => thread.isResolved === false);
  if (unresolved.length > 0) item.unresolved = unresolved.length;
  const closing = closes(node);
  if (closing.length > 0) item.closes = closing;
  // Already in the fragment, so free: the Today rail's "reviewed #702" and "updated after you approved it".
  const reviews = parseReviews(node).toSorted((a, b) => a.submitted - b.submitted);
  if (reviews.length > 0) item.reviews = reviews;
}

/** An issue or pull request node as a row shows it; null when the node isn't one or lacks what a row needs. */
export function parseItem(node: unknown, viewer: string): BoardItem | null {
  if (!isRecord(node)) return null;
  const item = baseItem(node);
  if (!item) return null;
  if (item.kind === "pr") {
    pullFields(item, node, viewer);
    return item;
  }
  const by = closedBy(node);
  if (by.length > 0) item.closedBy = by;
  return item;
}

/** A project's draft issue. */
export function parseDraft(node: unknown): BoardDraft | null {
  if (!isRecord(node) || node.__typename !== "DraftIssue") return null;
  return {
    kind: "draft",
    title: text(node.title) ?? "",
    updated: epoch(node.updatedAt) ?? 0,
    assignees: nodes(node.assignees).flatMap((user) => text(user.login) ?? []),
  };
}

/** The Projects (v2) an item's `projectItems` name, as `owner/projects/N`, one per project. */
export function projectKeys(node: unknown): string[] {
  if (!isRecord(node)) return [];
  const keys = new Set<string>();
  for (const entry of nodes(node.projectItems)) {
    const url = isRecord(entry.project) ? text(entry.project.url) : null;
    const key = url ? projectKeyOf(url) : null;
    if (key) keys.add(key);
  }
  return [...keys];
}

/** `owner/projects/N` from a GitHub project URL (`/orgs/<owner>/projects/<n>`, `/users/...`), else null. */
export function projectKeyOf(url: string): string | null {
  const match =
    /^https:\/\/github\.com\/(?:orgs|users)\/([\w.-]+)\/projects\/(\d+)(?:[/?#]|$)/.exec(url);
  return match ? `${match[1]}/projects/${match[2]}` : null;
}

// ---- the item page ----

/** The longest prefix of `value` within `max` UTF-8 bytes that ends on a character boundary. */
export function clipUtf8(value: string, max: number): { text: string; clipped: boolean } {
  const bytes = new TextEncoder().encode(value);
  if (bytes.length <= max) return { text: value, clipped: false };
  let end = max;
  // A byte of the form 10xxxxxx continues a character: step back to where it starts.
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), clipped: true };
}

/** One comment is clipped far below the item's body: thirty of them travel together. */
const COMMENT_MAX_BYTES = 16 * 1024;

function parseComments(node: Record<string, unknown>): BoardComment[] {
  const thread: BoardComment[] = [];
  for (const comment of nodes(node.thread)) {
    const author = loginOf(comment.author) ?? "ghost";
    const created = epoch(comment.createdAt);
    const url = text(comment.url);
    if (created === undefined || !url) continue;
    thread.push({
      author,
      bot: isBot(comment.author),
      body: clipUtf8(text(comment.body) ?? "", COMMENT_MAX_BYTES).text,
      created,
      url,
    });
  }
  return thread.slice(-BOARD.commentsLast);
}

function parseProjects(node: Record<string, unknown>): BoardItemProject[] {
  const projects: BoardItemProject[] = [];
  for (const entry of nodes(node.projectItems)) {
    const project = entry.project;
    const itemId = text(entry.id);
    if (!isRecord(project) || !itemId) continue;
    const projectId = text(project.id);
    const title = text(project.title);
    const url = text(project.url);
    if (!projectId || title === null || !url) continue;
    const field = isRecord(project.field) && text(project.field.id) ? project.field : null;
    const options = field
      ? nodesOf(field.options).flatMap((option) => {
          const id = text(option.id);
          const name = text(option.name);
          if (!id || name === null) return [];
          const color = text(option.color);
          return [color ? { id, name, color } : { id, name }];
        })
      : [];
    const value = isRecord(entry.fieldValueByName) ? entry.fieldValueByName : null;
    projects.push({
      projectId,
      itemId,
      title,
      url,
      statusField: field ? text(field.id) : null,
      option: value ? text(value.optionId) : null,
      options,
      canWrite: project.viewerCanUpdate === true,
    });
  }
  return projects;
}

function nodesOf(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

const SUBSCRIPTIONS = {
  SUBSCRIBED: "subscribed",
  UNSUBSCRIBED: "unsubscribed",
  IGNORED: "ignored",
} as const;

/** The item page's detail without its pull request part (`pull`), which only a pull request's own node carries. */
export function parseDetail(node: unknown, viewer: string): BoardItemDetail | null {
  const item = parseItem(node, viewer);
  if (!item || !isRecord(node)) return null;
  const id = text(node.id);
  if (!id) return null;
  const body = clipUtf8(text(node.body) ?? "", BOARD.bodyMaxBytes);
  const subscription = SUBSCRIPTIONS[text(node.viewerSubscription) as keyof typeof SUBSCRIPTIONS];
  return {
    ...item,
    id,
    body: body.text,
    bodyClipped: body.clipped,
    thread: parseComments(node),
    projects: parseProjects(node),
    subscription: subscription ?? null,
    canSubscribe: node.viewerCanSubscribe === true,
    canUpdate: node.viewerCanUpdate === true,
  };
}

const FAIL = new Set([
  "FAILURE",
  "ERROR",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "STALE",
]);

function checkState(node: Record<string, unknown>): BoardCheck["state"] {
  if (node.__typename === "StatusContext") {
    const state = text(node.state);
    if (state === "SUCCESS") return "pass";
    return state !== null && FAIL.has(state) ? "fail" : "pending";
  }
  const conclusion = text(node.conclusion);
  if (conclusion === "SUCCESS" || conclusion === "NEUTRAL") return "pass";
  if (conclusion === "SKIPPED") return "skipped";
  return conclusion !== null && FAIL.has(conclusion) ? "fail" : "pending";
}

/** A pull request's checks, one per check run or status, in GitHub's order. */
export function parseCheckRuns(node: Record<string, unknown>): BoardCheck[] {
  const rollup = node.statusCheckRollup;
  const contexts = isRecord(rollup) ? rollup.contexts : undefined;
  const runs: BoardCheck[] = [];
  for (const entry of nodes(contexts)) {
    const status = entry.__typename === "StatusContext";
    const name = status ? text(entry.context) : text(entry.name);
    if (!name) continue;
    const run: BoardCheck = { name, state: checkState(entry) };
    const started = epoch(entry.startedAt);
    const done = epoch(entry.completedAt);
    if (started !== undefined && done !== undefined && done >= started)
      run.seconds = Math.round((done - started) / 1000);
    const url = text(status ? entry.targetUrl : entry.detailsUrl);
    if (url) run.url = url;
    runs.push(run);
  }
  return runs;
}

const REVIEW_STATES = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
} as const;

/** The latest review of each reviewer. A pending review (the viewer's own draft) isn't shown. */
export function parseReviews(node: Record<string, unknown>): BoardReview[] {
  const reviews: BoardReview[] = [];
  for (const review of nodes(node.latestReviews)) {
    const state = REVIEW_STATES[text(review.state) as keyof typeof REVIEW_STATES];
    const author = loginOf(review.author);
    const submitted = epoch(review.submittedAt);
    if (!state || !author || submitted === undefined) continue;
    reviews.push({ author, bot: isBot(review.author), state, submitted });
  }
  return reviews;
}

/** What a pull request's own node says beyond its item. */
export function parsePullExtras(node: Record<string, unknown>): {
  head?: string;
  base?: string;
  files?: number;
} {
  const extras: { head?: string; base?: string; files?: number } = {};
  const head = text(node.headRefName);
  const base = text(node.baseRefName);
  const files = count(node.changedFiles);
  if (head) extras.head = head;
  if (base) extras.base = base;
  if (files !== undefined) extras.files = files;
  return extras;
}
