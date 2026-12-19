// The Table's pure rules (PLAN-v2 §1.7): the flat row list over the Project answer, with each issue's pull requests as
// rows under it, default folding, the row height, and what a row's pull request, checks and review
// cells say.
import type { BoardItem, BoardPrRef, BoardProjectItem, BoardProjectResponse } from "@hoorse/protocol/board";
import { formatNumber } from "../../../core/ext/format";
import { foldTodo, groupProject, isMine, type ProjectColumnModel, type ProjectWho } from "./model";

export type TableColumnId = "status" | "assignee" | "pull" | "checks" | "review" | "session" | "updated";

/** The columns after Title, left to right. */
export const TABLE_COLUMN_IDS: readonly TableColumnId[] = ["status", "assignee", "pull", "checks", "review", "session", "updated"];
export const TABLE_COLUMN_TITLES: Record<TableColumnId, string> = {
  status: "Status",
  assignee: "Assignee",
  pull: "Pull request",
  checks: "Checks",
  review: "Review",
  session: "Session",
  updated: "Updated",
};
export const TABLE_COLUMN_WIDTH: Record<TableColumnId, number> = {
  status: 120,
  assignee: 100,
  pull: 150,
  checks: 70,
  review: 110,
  session: 140,
  updated: 60,
};

/** The padding above and below a row's primary line: the Board card's own vertical padding (`py-2.5`). */
const ROW_PADDING = 10;

/** A row's height: the primary line between the card's padding, 40 pt at the default Work card size and more as its text grows; touch is never under 44. */
export function tableRowHeight(lineHeight: number, touch: boolean): number {
  return Math.max(touch ? 44 : 0, Math.round(lineHeight) + 2 * ROW_PADDING);
}

/**
 * A row's classes in the DataTable: a group on surface1, and your rows tinted under Team and Not assigned (under Mine every row is yours,
 * so none is). The tint is the hover fill (`interaction-highlight`), so a tinted row takes the surface's next step under the pointer.
 */
export function tableRowClass(row: TableRow, who: ProjectWho): string {
  if (row.type === "group") return "bg-surface1";
  return (row.type === "item" || row.type === "pull") && row.mine && who !== "mine" ? "bg-interaction-highlight hover:bg-surface2" : "";
}

/** The key of a group in the folds map: its Status option id, "" for No Status (as `expand` spells it). */
export function foldKey(option: string | null): string {
  return option ?? "";
}

function isClosed(entry: BoardProjectItem): boolean {
  const value = entry.item;
  return value.kind !== "draft" && (value.state === "closed" || value.state === "merged");
}

/** Done (any case) starts folded, and so does a group whose items are all closed. An empty group stays open: nothing to hide. */
export function defaultFolded(column: ProjectColumnModel): boolean {
  if (column.column.name.trim().toLowerCase() === "done") return true;
  return column.items.length > 0 && column.items.every(isClosed);
}

export type TableRow =
  | { type: "group"; key: string; option: string | null; name: string; color?: string; count: number; folded: boolean }
  | { type: "item"; key: string; entry: BoardProjectItem; status: string; color?: string; mine: boolean; pulls: number }
  /** One of an issue's pull requests (`closedBy`), under the issue's row; tinted with it. `issueUrl` is the issue's: the pull request is on its host. */
  | { type: "pull"; key: string; pull: BoardPrRef; mine: boolean; issueUrl: string }
  /** `expand` is what Show more reads whole: the group's option, or each of To Do's that was cut. */
  | { type: "more"; key: string; name: string; hidden: number; expand: string[] };

/**
 * The Table as one flat list for one virtualized `List`: each Status group's header, then its rows, each issue's pull
 * requests under it, and a "Show N more" row when the answer cut it, unless the group is folded. Group counts and rows
 * follow Mine, Not assigned and Team (`groupProject`); a pull request follows its issue and isn't counted.
 * The not-started options are one To Do group, as on the Board (`foldTodo`); each of its rows keeps its own Status.
 * `folds` holds the user's choices by `foldKey`; a group without one takes its default. No Status comes last, and only
 * when something is in it.
 */
export function tableRows(response: BoardProjectResponse, who: ProjectWho, folds: ReadonlyMap<string, boolean>): TableRow[] {
  const groups = foldTodo(groupProject(response, who, [])).filter((group) => group.column.option !== null || group.count > 0 || group.items.length > 0);
  groups.sort((a, b) => Number(a.column.option === null) - Number(b.column.option === null));
  const rows: TableRow[] = [];
  for (const group of groups) {
    const { option, name, color } = group.column;
    const key = foldKey(option);
    const folded = folds.get(key) ?? defaultFolded(group);
    rows.push({ type: "group", key: `group:${key}`, option, name, ...(color === undefined ? {} : { color }), count: group.count, folded });
    if (folded) continue;
    for (const entry of group.items) {
      const mine = isMine(entry, response.login);
      const issue = entry.item.kind === "issue" ? entry.item : null;
      const pulls = issue?.closedBy ?? [];
      const own = group.folded?.find((column) => column.option === entry.option) ?? group.column;
      rows.push({ type: "item", key: `item:${entry.id}`, entry, status: own.name, ...(own.color === undefined ? {} : { color: own.color }), mine, pulls: pulls.length });
      if (issue) for (const pull of pulls) rows.push({ type: "pull", key: `pull:${entry.id}:${pull.ref}`, pull, mine, issueUrl: issue.url });
    }
    if (group.hidden > 0) rows.push({ type: "more", key: `more:${key}`, name, hidden: group.hidden, expand: group.expand });
  }
  return rows;
}

/** The pull request a row speaks of: a pull request's own row, or an issue's pull request's row under it. */
export interface TablePull {
  ref: string;
  state: BoardItem["state"];
  checks?: BoardItem["checks"];
  review?: BoardItem["review"];
  viewerReview?: BoardItem["viewerReview"];
  added?: number;
  removed?: number;
}

/** A pull request's own row's cells; an issue's row has none (its pull requests' rows under it do), nor a draft's. */
export function rowPull(entry: BoardProjectItem): TablePull | null {
  const value = entry.item;
  if (value.kind !== "pr") return null;
  return {
    ref: value.ref,
    state: value.state,
    ...(value.checks ? { checks: value.checks } : {}),
    ...(value.review ? { review: value.review } : {}),
    ...(value.viewerReview ? { viewerReview: value.viewerReview } : {}),
    ...(value.added === undefined ? {} : { added: value.added }),
    ...(value.removed === undefined ? {} : { removed: value.removed }),
  };
}

/** The cells of an issue's pull request's row. */
export function childPull(pull: BoardPrRef): TablePull {
  return {
    ref: pull.ref,
    state: pull.state,
    ...(pull.checks ? { checks: pull.checks } : {}),
    ...(pull.review ? { review: pull.review } : {}),
    ...(pull.added === undefined ? {} : { added: pull.added }),
    ...(pull.removed === undefined ? {} : { removed: pull.removed }),
  };
}

/**
 * What the item menu acts on for an issue's pull request's row: `closedBy` carries the ref, title and author only, so the rest is
 * the ref's (`owner/repo#702`) and the page is on the issue's host. Null for a ref or url that doesn't read that way.
 */
export function pullBoardItem(pull: BoardPrRef, issueUrl: string): BoardItem | null {
  const ref = /^(.+)#(\d+)$/.exec(pull.ref);
  const origin = /^https?:\/\/[^/]+/.exec(issueUrl)?.[0];
  if (!ref || !origin) return null;
  const [, repo = "", number = ""] = ref;
  return {
    ref: pull.ref,
    kind: "pr",
    number: Number(number),
    repo,
    title: pull.title ?? pull.ref,
    url: `${origin}/${repo}/pull/${number}`,
    state: pull.state,
    ...(pull.author ? { author: pull.author } : {}),
    assignees: [],
    labels: [],
    comments: 0,
    updated: 0,
  };
}

/** The Review cell's pill: nothing once the pull request is merged or closed. */
export function reviewCell(pull: TablePull): { label: string; variant: "success" | "error" | "muted" } | null {
  if (pull.state === "merged" || pull.state === "closed") return null;
  if (pull.state === "draft") return { label: "Draft", variant: "muted" };
  if (pull.review === "approved") return { label: pull.viewerReview === "approved" ? "Approved by you" : "Approved", variant: "success" };
  if (pull.review === "changes") return { label: "Changes requested", variant: "error" };
  if (pull.review === "required") return { label: "Review required", variant: "muted" };
  if (pull.review === "none") return { label: "No review", variant: "muted" };
  return null;
}

/** "+1,351" and "−30", or null when the pull request's counts are unknown. */
export function diffCell(pull: Pick<TablePull, "added" | "removed">): { added: string; removed: string } | null {
  if (pull.added === undefined && pull.removed === undefined) return null;
  return { added: `+${formatNumber(pull.added ?? 0, 0)}`, removed: `−${formatNumber(pull.removed ?? 0, 0)}` };
}

/** The Assignee cell: the assignees, else a pull request's author. */
export function rowPeople(entry: BoardProjectItem): string[] {
  const value = entry.item;
  if (value.assignees.length > 0) return value.assignees;
  return value.kind === "pr" && value.author ? [value.author] : [];
}
