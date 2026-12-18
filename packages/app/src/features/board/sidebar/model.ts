// The sidebar section's data (PLAN-v2 §1.8): up to three Needs you items from My work's reading, what is left of
// them, and the summary line under them. Pure: the section memos it.
import type { BoardMineResponse, MineGroup, MineReason } from "@hoorse/protocol/board";
import { needsCount, promoteNeeds, reasonText, type MineItem } from "../mine";
import type { BoardSession } from "../sessions";
import type { BoardReading } from "../store";

/** The rows the section shows; the rest of Needs you is counted in its summary. */
const SIDEBAR_ROWS = 3;

export interface SidebarModel {
  /** Needs you after promotion. */
  total: number;
  /** The newest-updated first SIDEBAR_ROWS of them, as My work orders its Needs you. */
  rows: MineItem[];
  /** Needs you items without a row. */
  more: number;
  /** Waiting on others, and the pull requests you approved that wait to merge. */
  waiting: number;
  /** Shipped today, as My work's "Shipped today" counts them. */
  shipped: number;
}

/**
 * The section's content from the reader host's last `board.mine` reading, or null where the section stays out of the
 * sidebar: nothing read yet, gh can't read (signed out, missing), a host older than the Board, or nothing needs you.
 * A failed refresh keeps the last reading on show.
 */
export function sidebarModel(
  reading: BoardReading<BoardMineResponse> | null,
  index: ReadonlyMap<string, readonly BoardSession[]>,
): SidebarModel | null {
  const value = reading?.value;
  if (!value || value.gh !== "ok" || reading.failure?.kind === "outdated") return null;
  const items = promoteNeeds(value.entries, index);
  const total = needsCount(items);
  if (total === 0) return null;
  const rows = items
    .filter((item) => item.entry.group === "needs")
    .sort((a, b) => b.entry.item.updated - a.entry.item.updated)
    .slice(0, SIDEBAR_ROWS);
  const count = (...groups: MineGroup[]) => items.filter((item) => groups.includes(item.entry.group)).length;
  return { total, rows, more: total - rows.length, waiting: count("waiting", "approved"), shipped: count("shipped") };
}

/** "1 more needs you · 4 waiting · 5 shipped today", leaving out the zero parts; null when none is left. */
export function sidebarSummary(model: SidebarModel): string | null {
  const parts: string[] = [];
  if (model.more > 0) parts.push(`${model.more} more ${model.more === 1 ? "needs" : "need"} you`);
  if (model.waiting > 0) parts.push(`${model.waiting} waiting`);
  if (model.shipped > 0) parts.push(`${model.shipped} shipped today`);
  return parts.length ? parts.join(" · ") : null;
}

/** The reasons an item is in Needs you by itself; any other reason means a session's open need moved it there. */
const OWN_REASONS: ReadonlySet<MineReason> = new Set(["review-requested", "changes-requested", "checks-failing", "unresolved", "ready", "assigned"]);

/** A row's reason, as text; failing checks are red. */
export function sidebarReason(item: MineItem): { text: string; danger: boolean } {
  if (item.need && !OWN_REASONS.has(item.entry.reason)) return { text: "session needs you", danger: false };
  return { text: reasonText(item.entry), danger: item.entry.reason === "checks-failing" };
}
