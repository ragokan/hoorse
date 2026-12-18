// Pure Project view rules: grouping the flat item list into Status columns, folding the not-started ones into To Do,
// the Mine and Not assigned filters and the counts each filter shows. Contract: packages/oc-plugin/src/board/shared.ts (PLAN §1.5).
import { boardItemMatches, NO_ASSIGNEE, type BoardColumn, type BoardFilter, type BoardItem, type BoardPrRef, type BoardProjectItem, type BoardProjectResponse } from "@hoorse/protocol/board";
import type { BoardPrefs } from "../prefs";
import type { ColorToken } from "../../../ui/text";

/** An item older than this many days gets the quiet pill ("quiet 28d"). */
export const QUIET_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

const STATUS_COLORS: Record<string, ColorToken> = {
  GRAY: "foreground-muted",
  BLUE: "status-dot-running",
  GREEN: "status-dot-success",
  YELLOW: "status-idle",
  ORANGE: "status-dot-warning",
  RED: "status-dot-danger",
  PINK: "identity-fg-pink",
  PURPLE: "status-merged",
};

/** A GitHub project option's colour as a theme tone; an unknown or absent colour is muted. */
export function statusColor(color: string | undefined): ColorToken {
  return color ? (STATUS_COLORS[color.toUpperCase()] ?? "foreground-muted") : "foreground-muted";
}

/** A column's stable test-ID suffix ("Code Review" -> "code-review"). */
export function columnSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "column";
}

/** The `expand` request value of a column: the option id, or "" for No Status. */
export function expandValue(option: string | null): string {
  return option ?? "";
}

/** Whether an item is yours: you are an assignee, or the PR's author when it has no assignees. */
export function isMine(entry: BoardProjectItem, login: string | null): boolean {
  if (!login) return false;
  const me = login.toLowerCase();
  const value = entry.item;
  if (value.assignees.some((assignee) => assignee.toLowerCase() === me)) return true;
  return value.kind === "pr" && value.assignees.length === 0 && value.author?.toLowerCase() === me;
}

/** The Project view's people filter: every card (Team), yours (Mine) or the ones with no assignee (Not assigned). */
export type ProjectWho = "team" | "mine" | "unassigned";

export const WHO_LABEL: Record<ProjectWho, string> = { mine: "Mine", unassigned: "Not assigned", team: "Team" };

/** The filter of the saved `mineOnly`: true is Mine, "unassigned" Not assigned, anything else Team. */
export function projectWho(mineOnly: BoardPrefs["mineOnly"]): ProjectWho {
  return mineOnly === true ? "mine" : mineOnly === "unassigned" ? "unassigned" : "team";
}

/** The `mineOnly` value that saves a filter. */
export function whoPref(who: ProjectWho): BoardPrefs["mineOnly"] {
  return who === "mine" ? true : who === "unassigned" ? "unassigned" : false;
}

const UNASSIGNED: BoardFilter = { assignees: [NO_ASSIGNEE] };

/** Whether an item has no assignee: the filters' "No assignee" rule (`boardItemMatches`), which the plugin counts by. */
export function isUnassigned(entry: BoardProjectItem): boolean {
  return boardItemMatches(entry.item, UNASSIGNED);
}

function passes(entry: BoardProjectItem, who: ProjectWho, login: string | null): boolean {
  return who === "mine" ? isMine(entry, login) : who === "unassigned" ? isUnassigned(entry) : true;
}

/** A column's server count under a filter; null for Not assigned from a plugin that doesn't count it. */
export function whoCount(column: BoardColumn, who: ProjectWho): number | null {
  return who === "mine" ? column.mine : who === "unassigned" ? (column.unassigned ?? null) : column.count;
}

export interface ProjectColumnModel {
  /** A folded column (To Do) is named for its options and takes the first one's id and colour; its counts are their sums. */
  column: BoardColumn;
  items: BoardProjectItem[];
  /** The count under the active filter (the server's column.count, mine or unassigned; the loaded cards' from a plugin without unassigned). */
  count: number;
  /** How many filtered items the response did not return (the "Show N more" count). */
  hidden: number;
  expanded: boolean;
  /** The `expand` values that read the column whole: its Status options the response cut. Empty when nothing is hidden. */
  expand: string[];
  /** The Status options folded into the column, in the field's order; only a folded column has it. */
  folded?: BoardColumn[];
}

/**
 * Groups the response's flat items into its columns (the Status field's order), keeping each column's
 * item order. Mine drops other people's items, Not assigned the assigned ones; counts come from the server's column counts.
 * A plugin that doesn't count Not assigned leaves its count to the loaded cards, with no Show more.
 * `expanded` holds the `expand` values the response was read whole for.
 */
export function groupProject(
  response: BoardProjectResponse,
  who: ProjectWho,
  expanded: readonly string[],
): ProjectColumnModel[] {
  const byOption = new Map<string | null, BoardProjectItem[]>();
  for (const entry of response.items) {
    if (!passes(entry, who, response.login)) continue;
    const list = byOption.get(entry.option);
    if (list) list.push(entry);
    else byOption.set(entry.option, [entry]);
  }
  return response.columns.map((column) => {
    const items = byOption.get(column.option) ?? [];
    const count = whoCount(column, who) ?? items.length;
    const hidden = Math.max(0, count - items.length);
    return {
      column,
      items,
      count,
      hidden,
      expanded: expanded.includes(expandValue(column.option)),
      expand: hidden > 0 ? [expandValue(column.option)] : [],
    };
  });
}

/** The name the not-started Status options are folded into. */
export const TODO_NAME = "To Do";

// A name that says work has begun ("Not started" does not).
const STARTED = /\b(in[ -]?progress|doing|started|review)\b/i;
const NOT_STARTED = /triage|backlog|to[ -]?do|next sprint|planning|not started/i;

/**
 * The Status options folded into To Do: every option before the project's first one that says work has begun (In
 * Progress, Doing, Started, a Review), whatever it is called; with no such option, the ones whose names say not started
 * (Triage, Backlog, To do, Next Sprint, Planning). No Status never folds, and a single option stays as it is.
 */
function notStarted(columns: readonly BoardColumn[]): ReadonlySet<string | null> {
  const named = columns.filter((column) => column.option !== null);
  const started = named.findIndex((column) => STARTED.test(column.name) && !/\bnot\b/i.test(column.name));
  const options = started < 0 ? named.filter((column) => NOT_STARTED.test(column.name)) : named.slice(0, started);
  return new Set(options.length > 1 ? options.map((column) => column.option) : []);
}

/**
 * The not-started columns as one, named To Do, where the first of them was: its cards are theirs newest first (as
 * the plugin orders a column), its counts their sums, and its Show more reads each option the response cut whole.
 * The other columns stay as they are.
 */
export function foldTodo(columns: readonly ProjectColumnModel[]): ProjectColumnModel[] {
  const folded = notStarted(columns.map((model) => model.column));
  const parts = columns.filter((model) => folded.has(model.column.option));
  const first = parts[0];
  if (!first) return [...columns];
  const sum = (value: (part: ProjectColumnModel) => number) => parts.reduce((total, part) => total + value(part), 0);
  const color = first.column.color;
  const merged: ProjectColumnModel = {
    column: {
      option: first.column.option,
      name: TODO_NAME,
      ...(color === undefined ? {} : { color }),
      count: sum((part) => part.column.count),
      mine: sum((part) => part.column.mine),
      ...(parts.every((part) => part.column.unassigned !== undefined) ? { unassigned: sum((part) => part.column.unassigned ?? 0) } : {}),
    },
    items: parts.flatMap((part) => part.items).sort((a, b) => b.item.updated - a.item.updated),
    count: sum((part) => part.count),
    hidden: sum((part) => part.hidden),
    expanded: parts.some((part) => part.expanded),
    expand: parts.flatMap((part) => part.expand),
    folded: parts.map((part) => part.column),
  };
  return columns.flatMap((model) => (model === first ? [merged] : folded.has(model.column.option) ? [] : [model]));
}

/**
 * One response from the answers to one `expand` request each. `board.project` returns a single column whole, so To Do
 * is read once per option the response cut (the answers follow `expand`'s order): each later answer's own option
 * replaces what the first one returned of it.
 */
export function mergeExpanded(answers: readonly BoardProjectResponse[], expand: readonly string[]): BoardProjectResponse {
  const first = answers[0]!;
  if (answers.length === 1) return first;
  const replaced = new Set(expand.slice(1));
  return {
    ...first,
    items: [
      ...first.items.filter((entry) => !replaced.has(expandValue(entry.option))),
      ...answers.slice(1).flatMap((answer, at) => answer.items.filter((entry) => expandValue(entry.option) === expand[at + 1])),
    ],
  };
}

/** The total item count under a filter: the sum of the columns' counts; null when a column has none (`whoCount`). */
export function filterTotal(columns: readonly BoardColumn[], who: ProjectWho): number | null {
  let total = 0;
  for (const column of columns) {
    const count = whoCount(column, who);
    if (count === null) return null;
    total += count;
  }
  return total;
}

/** Whether an item's last update is more than 14 days before `now`. */
export function isQuiet(updated: number, now: number): boolean {
  return now - updated > QUIET_AFTER_MS;
}

/** A column's "…" menu: Show all N (only while some are hidden) and Open on GitHub. No Collapse: no column folds to a strip. */
export function columnMenu(column: ProjectColumnModel): { id: "show-all" | "github"; label: string }[] {
  const items: { id: "show-all" | "github"; label: string }[] = [];
  if (column.hidden > 0 && !column.expanded) items.push({ id: "show-all", label: `Show all ${column.count}` });
  items.push({ id: "github", label: "Open on GitHub" });
  return items;
}
