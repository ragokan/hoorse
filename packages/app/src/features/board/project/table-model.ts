// The Table's pure rules (PLAN-v2 §1.7): the flat row list over the Project answer, default folding, which columns
// fit, the row height, and what a row's pull request, checks and review cells say.
import type { BoardItem, BoardProjectItem, BoardProjectResponse } from "@hoorse/protocol/board";
import { thousands } from "../item/format";
import { groupProject, isMine, type ProjectColumnModel } from "./model";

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
// The row's classes in table.tsx (`gap-3`, `px-3`, and `px-5` around the rows) are these three numbers.
/** Between cells. */
export const TABLE_GAP = 12;
/** A row's padding each side. */
export const TABLE_ROW_PAD = 12;
/** The table's margin each side of its rows. */
const TABLE_EDGE = 20;
/** The Title's least width: with it, every column fits from 1100 pt of main width, below which Session goes first. */
const TABLE_TITLE_MIN = 202;

/** As the table narrows, these go in this order; the rest stay however narrow it is. */
const DROPPED: readonly TableColumnId[] = ["session", "pull", "review"];

function room(columns: readonly TableColumnId[]): number {
  let width = TABLE_TITLE_MIN + 2 * (TABLE_EDGE + TABLE_ROW_PAD);
  for (const id of columns) width += TABLE_COLUMN_WIDTH[id] + TABLE_GAP;
  return width;
}

/** The columns that fit `width` (the table's own measured width): all of them, then without Session, Pull request, Review. */
export function tableColumns(width: number): TableColumnId[] {
  let columns = [...TABLE_COLUMN_IDS];
  for (const id of DROPPED) {
    if (room(columns) <= width) break;
    columns = columns.filter((column) => column !== id);
  }
  return columns;
}

/** A row's height: 36 pt, or the primary line plus 16 when the Work card's text is larger; touch is never under 44. */
export function tableRowHeight(lineHeight: number, touch: boolean): number {
  return Math.max(touch ? 44 : 36, Math.round(lineHeight) + 16);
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
  | { type: "item"; key: string; entry: BoardProjectItem; status: string; color?: string; mine: boolean }
  | { type: "more"; key: string; option: string | null; name: string; hidden: number };

/**
 * The Table as one flat list for one virtualized `List`: each Status group's header, then its rows and a "Show N more"
 * row when the answer cut it, unless the group is folded. Group counts and rows follow Mine and Team (`groupProject`).
 * `folds` holds the user's choices by `foldKey`; a group without one takes its default. No Status comes last, and only
 * when something is in it.
 */
export function tableRows(response: BoardProjectResponse, mineOnly: boolean, folds: ReadonlyMap<string, boolean>): TableRow[] {
  const groups = groupProject(response, mineOnly, null).filter((group) => group.column.option !== null || group.count > 0 || group.items.length > 0);
  groups.sort((a, b) => Number(a.column.option === null) - Number(b.column.option === null));
  const rows: TableRow[] = [];
  for (const group of groups) {
    const { option, name, color } = group.column;
    const key = foldKey(option);
    const folded = folds.get(key) ?? defaultFolded(group);
    rows.push({ type: "group", key: `group:${key}`, option, name, ...(color === undefined ? {} : { color }), count: group.count, folded });
    if (folded) continue;
    for (const entry of group.items) {
      rows.push({
        type: "item",
        key: `item:${entry.id}`,
        entry,
        status: name,
        ...(color === undefined ? {} : { color }),
        mine: isMine(entry, response.login),
      });
    }
    if (group.hidden > 0) rows.push({ type: "more", key: `more:${key}`, option, name, hidden: group.hidden });
  }
  return rows;
}

/** The pull request a row speaks of: its own, or the one that closes an issue. */
export interface TablePull {
  ref: string;
  /** "#702" for an issue's closing pull request; null on a pull request's own row, whose title is the pull request. */
  number: string | null;
  state: BoardItem["state"];
  checks?: BoardItem["checks"];
  review?: BoardItem["review"];
  viewerReview?: BoardItem["viewerReview"];
  added?: number;
  removed?: number;
}

/** The answer's pull requests by lower-cased ref, for the diff of an issue's closing pull request when it is a project item too. */
export function pullsByRef(response: BoardProjectResponse): Map<string, BoardItem> {
  const pulls = new Map<string, BoardItem>();
  for (const entry of response.items) {
    const value = entry.item;
    if (value.kind === "pr") pulls.set(value.ref.toLowerCase(), value);
  }
  return pulls;
}

function refNumber(ref: string): string {
  const at = ref.lastIndexOf("#");
  return at >= 0 ? ref.slice(at) : ref;
}

/** An issue's open (or draft) closing pull request, else the first one. */
export function rowPull(entry: BoardProjectItem, pulls: ReadonlyMap<string, BoardItem>): TablePull | null {
  const value = entry.item;
  if (value.kind === "draft") return null;
  if (value.kind === "pr") {
    return {
      ref: value.ref,
      number: null,
      state: value.state,
      ...(value.checks ? { checks: value.checks } : {}),
      ...(value.review ? { review: value.review } : {}),
      ...(value.viewerReview ? { viewerReview: value.viewerReview } : {}),
      ...(value.added === undefined ? {} : { added: value.added }),
      ...(value.removed === undefined ? {} : { removed: value.removed }),
    };
  }
  const closers = value.closedBy ?? [];
  const pick = closers.find((pr) => pr.state === "open" || pr.state === "draft") ?? closers[0];
  if (!pick) return null;
  const known = pulls.get(pick.ref.toLowerCase());
  return {
    ref: pick.ref,
    number: refNumber(pick.ref),
    state: pick.state,
    ...(pick.checks ? { checks: pick.checks } : {}),
    ...(pick.review ? { review: pick.review } : {}),
    ...(known?.added === undefined ? {} : { added: known.added }),
    ...(known?.removed === undefined ? {} : { removed: known.removed }),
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
  return { added: `+${thousands(pull.added ?? 0)}`, removed: `−${thousands(pull.removed ?? 0)}` };
}

/** The Assignee cell: the assignees, else a pull request's author. */
export function rowPeople(entry: BoardProjectItem): string[] {
  const value = entry.item;
  if (value.assignees.length > 0) return value.assignees;
  return value.kind === "pr" && value.author ? [value.author] : [];
}
