// Pure Project view rules: grouping the flat item list into Status columns, the Mine filter and the
// counts each filter shows. Contract: packages/oc-plugin/src/board/shared.ts (PLAN §1.5).
import type { BoardColumn, BoardItem, BoardPrRef, BoardProjectItem, BoardProjectResponse } from "@hoorse/protocol/board";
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

export interface ProjectColumnModel {
  column: BoardColumn;
  items: BoardProjectItem[];
  /** The count under the active filter (the server's column.count or column.mine). */
  count: number;
  /** How many filtered items the response did not return (the "Show N more" count). */
  hidden: number;
  expanded: boolean;
}

/**
 * Groups the response's flat items into its columns (the Status field's order), keeping each column's
 * item order. Mine drops other people's items; counts always come from the server's column counts.
 */
export function groupProject(
  response: BoardProjectResponse,
  mineOnly: boolean,
  expanded: string | null,
): ProjectColumnModel[] {
  const byOption = new Map<string | null, BoardProjectItem[]>();
  for (const entry of response.items) {
    if (mineOnly && !isMine(entry, response.login)) continue;
    const list = byOption.get(entry.option);
    if (list) list.push(entry);
    else byOption.set(entry.option, [entry]);
  }
  return response.columns.map((column) => {
    const items = byOption.get(column.option) ?? [];
    const count = mineOnly ? column.mine : column.count;
    return {
      column,
      items,
      count,
      hidden: Math.max(0, count - items.length),
      expanded: expanded !== null && expanded === expandValue(column.option),
    };
  });
}

/** The total item count under a filter: the sum of the columns' Team or Mine counts. */
export function filterTotal(columns: readonly BoardColumn[], mineOnly: boolean): number {
  let total = 0;
  for (const column of columns) total += mineOnly ? column.mine : column.count;
  return total;
}

/** Whether an item's last update is more than 14 days before `now`. */
export function isQuiet(updated: number, now: number): boolean {
  return now - updated > QUIET_AFTER_MS;
}

/** The pull requests that closed an issue by merging: a Done card names these, never one closed without merging. */
export function mergedClosers(item: BoardItem): BoardPrRef[] {
  return (item.closedBy ?? []).filter((pull) => pull.state === "merged");
}

/** The closing pull request an open issue's card shows: the first open one, else the newest (the item page's rule). */
export function linkedCloser(item: BoardItem): BoardPrRef | undefined {
  const pulls = item.closedBy ?? [];
  const open = pulls.find((pull) => pull.state === "open" || pull.state === "draft");
  return open ?? pulls.toSorted((a, b) => refNumberOf(b.ref) - refNumberOf(a.ref))[0];
}

function refNumberOf(ref: string): number {
  return Number(ref.slice(ref.lastIndexOf("#") + 1)) || 0;
}

/** A column's "…" menu: Show all N (only while some are hidden) and Open on GitHub. No Collapse: no column folds to a strip. */
export function columnMenu(column: ProjectColumnModel): { id: "show-all" | "github"; label: string }[] {
  const items: { id: "show-all" | "github"; label: string }[] = [];
  if (column.hidden > 0 && !column.expanded) items.push({ id: "show-all", label: `Show all ${column.count}` });
  items.push({ id: "github", label: "Open on GitHub" });
  return items;
}
