// The item page's pure display helpers: words for a state, the checks list's order and fold, the review line, dates.
import type { BoardCheck, BoardItem, BoardReview } from "@hoorse/protocol/board";
import { REVIEW_LABEL } from "@hoorse/protocol/work";
import type { WorkNeed } from "@hoorse/protocol/work";

/** "Issue" or "Pull request": the line under a page's title. */
export function kindWord(kind: BoardItem["kind"]): string {
  return kind === "issue" ? "Issue" : "Pull request";
}

/** "Open", "Draft", "Merged" or "Closed". */
export function stateWord(state: BoardItem["state"]): string {
  return { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" }[state];
}

/** Whether a review request names a team ("org/team") rather than a user: a team has no avatar image. */
export function isTeam(name: string): boolean {
  return name.includes("/");
}

/** The avatar's letter: the first character of a login, upper case. */
export function initial(login: string): string {
  return (login.trim().charAt(0) || "?").toUpperCase();
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "16 Dec", and "16 Dec 2025" for another year than `now`'s. QuickJS has no dependable `Intl`, so the months are spelled out. */
export function shortDate(ms: number, now: number = Date.now()): string {
  const date = new Date(ms);
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]}`;
  return date.getFullYear() === new Date(now).getFullYear() ? day : `${day} ${date.getFullYear()}`;
}

/** "3m 0s", "42s": a check's run time. */
export function duration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return total < 60 ? `${total}s` : `${Math.floor(total / 60)}m ${total % 60}s`;
}

/** What the checks list shows before it folds: every check that needs a look, then passes, up to this many rows. */
export const CHECKS_SHOWN = 6;

const CHECK_ORDER: Record<BoardCheck["state"], number> = { fail: 0, pending: 1, pass: 2, skipped: 3 };

export interface CheckRows {
  rows: BoardCheck[];
  /** How many checks the fold holds. */
  folded: number;
  /** Every folded check passed (or was skipped): the fold says "passed". */
  foldedPassed: boolean;
}

/**
 * The checks, failing first and then pending, passed and skipped (their order kept), cut to `limit` rows unless `expanded`; the ones that
 * need a look (failing, pending) always show.
 */
export function checkRows(runs: readonly BoardCheck[], expanded = false, limit = CHECKS_SHOWN): CheckRows {
  const sorted = [...runs].sort((a, b) => CHECK_ORDER[a.state] - CHECK_ORDER[b.state]);
  // Every failing and pending check shows, whatever their number; passes fill what is left of the rows.
  const open = sorted.filter((run) => run.state === "fail" || run.state === "pending").length;
  const shown = expanded ? sorted.length : Math.max(limit, open);
  const rest = sorted.slice(shown);
  return {
    rows: sorted.slice(0, shown),
    folded: rest.length,
    foldedPassed: rest.every((run) => run.state === "pass" || run.state === "skipped"),
  };
}

/** "14 of 15 passed" (skipped checks count as passed, as GitHub's rollup does); null without checks. */
export function checksNote(runs: readonly BoardCheck[]): string | null {
  if (runs.length === 0) return null;
  const passed = runs.filter((run) => run.state === "pass" || run.state === "skipped").length;
  return `${passed} of ${runs.length} passed`;
}

const REVIEW_VERB: Record<BoardReview["state"], string> = {
  approved: "approved",
  changes: "requested changes",
  commented: "commented",
  dismissed: "was dismissed",
};

/**
 * A pull request's review line: its state and who has the next move ("Review required · requested from sam, northwind/core-team"), then
 * what reviewers did ("Copilot commented") and the unresolved threads ("2 unresolved").
 */
export function reviewLine(item: Pick<BoardItem, "review" | "requested" | "unresolved">, reviews: readonly BoardReview[] = []): string {
  const parts: string[] = [REVIEW_LABEL[item.review ?? "none"]];
  const requested = item.requested ?? [];
  if (requested.length > 0) parts.push(`requested from ${requested.join(", ")}`);
  for (const review of reviews) if (review.state !== "dismissed") parts.push(`${review.author} ${REVIEW_VERB[review.state]}`);
  if (item.unresolved) parts.push(`${item.unresolved} unresolved`);
  return parts.join(" · ");
}

/** The newest open need among a session's, or undefined. */
export function newestNeed(needs: readonly WorkNeed[]): WorkNeed | undefined {
  let newest: WorkNeed | undefined;
  for (const need of needs) if (!newest || need.created > newest.created) newest = need;
  return newest;
}

/** 2320 → "2,320" (QuickJS has no dependable `Intl`). */
export function thousands(count: number): string {
  return String(Math.round(count)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** "+1,156 −1,065", or null when the pull request has no counts. */
export function diffWords(item: Pick<BoardItem, "added" | "removed">): { added: string; removed: string } | null {
  if (item.added === undefined && item.removed === undefined) return null;
  return { added: `+${thousands(item.added ?? 0)}`, removed: `−${thousands(item.removed ?? 0)}` };
}

/** The most "From the PR" shows of a closing PR's description. */
const PR_EXCERPT_MAX = 280;

/**
 * "From the PR": the description's first paragraph that isn't a heading, an image, a list, a quote, a table or code, clipped at
 * PR_EXCERPT_MAX characters; null with none.
 */
export function prExcerpt(body: string | undefined): string | null {
  const paragraphs = (body ?? "").replace(/\r\n/g, "\n").split(/\n\s*\n/);
  for (const raw of paragraphs) {
    const text = raw.trim();
    if (!text || /^(#{1,6}\s|!\[|[-*+]\s|\d+[.)]\s|>|\||```|<)/.test(text)) continue;
    const chars = Array.from(text);
    return chars.length <= PR_EXCERPT_MAX ? text : `${chars.slice(0, PR_EXCERPT_MAX - 1).join("").trimEnd()}…`;
  }
  return null;
}

/** Who the item is with: "assigned to you", "assigned to omernury +1", or who opened it. */
export function whoLine(item: Pick<BoardItem, "kind" | "assignees" | "author">, login: string | null): { who: string; text: string } | null {
  const mine = login !== null && item.assignees.some((name) => name.toLowerCase() === login.toLowerCase());
  if (mine) return { who: login, text: "assigned to you" };
  const first = item.assignees[0];
  if (first) return { who: first, text: `assigned to ${first}${item.assignees.length > 1 ? ` +${item.assignees.length - 1}` : ""}` };
  if (item.author) return { who: item.author, text: `${item.kind === "pr" ? "by" : "opened by"} ${item.author}` };
  return null;
}
