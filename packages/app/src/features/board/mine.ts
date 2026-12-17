// My work on the device (PLAN §1.4): the plugin groups the items; here an item a session links with open needs moves to
// Needs you, the groups are ordered and flattened into one list with header rows, and the Today rail's events are
// derived from the same reading. Pure: the screen and the nav count memo it.
import type { MineEntry, MineGroup } from "@hoorse/protocol/board";
import type { BoardSession } from "./sessions";

export const MINE_GROUPS: readonly MineGroup[] = ["needs", "waiting", "approved", "shipped"];

export const MINE_GROUP_TITLES: Record<MineGroup, string> = {
  needs: "Needs you",
  waiting: "Waiting on others",
  approved: "You approved, not merged",
  shipped: "Shipped today",
};

/** A linked session's newest open need, shown under the item's row. */
export interface PromotedNeed {
  title: string;
  created: number;
  session: BoardSession;
}

/** An entry as My work shows it: its group after promotion, and the need that moved it. */
export interface MineItem {
  entry: MineEntry;
  need?: PromotedNeed;
}

/**
 * Moves every entry a session with open needs links to Needs you, keeping its reason, with the newest need
 * (PLAN §1.4, "Attention items from linked sessions"). `index` is `sessionsByRef`: lower-cased ref → sessions.
 */
export function promoteNeeds(entries: readonly MineEntry[], index: ReadonlyMap<string, readonly BoardSession[]>): MineItem[] {
  return entries.map((entry) => {
    let need: PromotedNeed | undefined;
    for (const session of index.get(entry.item.ref.toLowerCase()) ?? [])
      for (const open of session.needs)
        if (!need || open.created > need.created) need = { title: open.title, created: open.created, session };
    if (!need) return { entry };
    return { entry: entry.group === "needs" ? entry : { ...entry, group: "needs" }, need };
  });
}

/** The nav row's count: Needs you after promotion. */
export function needsCount(items: readonly MineItem[]): number {
  return items.filter((item) => item.entry.group === "needs").length;
}

/** When a shipped item shipped: a merged PR's mergedAt, an issue's closedAt. */
function shippedAt(entry: MineEntry): number {
  return entry.item.closed ?? entry.item.updated;
}

export type MineRow =
  | { type: "header"; key: string; group: MineGroup; count: number; /** waiting: the oldest update. */ oldest?: number }
  | { type: "item"; key: string; item: MineItem; /** A merged PR under the shipped issue it closes. */ nested: boolean };

/**
 * The groups in order, each a header row and its items (needs, waiting and approved newest update first, shipped newest
 * ship first), as one flat list for one virtualized `List`. A merged PR whose `parent` shipped too sits under it.
 */
export function mineRows(items: readonly MineItem[]): MineRow[] {
  const rows: MineRow[] = [];
  for (const group of MINE_GROUPS) {
    const members = items.filter((item) => item.entry.group === group);
    if (!members.length) continue;
    if (group !== "shipped") {
      members.sort((a, b) => b.entry.item.updated - a.entry.item.updated);
      const oldest = group === "waiting" ? Math.min(...members.map((item) => item.entry.item.updated)) : undefined;
      rows.push({ type: "header", key: `header:${group}`, group, count: members.length, ...(oldest === undefined ? {} : { oldest }) });
      for (const item of members) rows.push({ type: "item", key: `item:${item.entry.item.ref}`, item, nested: false });
      continue;
    }
    members.sort((a, b) => shippedAt(b.entry) - shippedAt(a.entry));
    const refs = new Set(members.map((item) => item.entry.item.ref));
    const kids = new Map<string, MineItem[]>();
    const top: MineItem[] = [];
    for (const item of members) {
      const parent = item.entry.parent;
      if (parent && parent !== item.entry.item.ref && refs.has(parent)) kids.set(parent, [...(kids.get(parent) ?? []), item]);
      else top.push(item);
    }
    rows.push({ type: "header", key: "header:shipped", group, count: members.length });
    for (const item of top) {
      rows.push({ type: "item", key: `item:${item.entry.item.ref}`, item, nested: false });
      for (const kid of kids.get(item.entry.item.ref) ?? []) rows.push({ type: "item", key: `item:${kid.entry.item.ref}`, item: kid, nested: true });
    }
  }
  return rows;
}

/** A Today rail event (PLAN §1.4): derived from the reading, no extra read. */
export interface TodayEvent {
  key: string;
  at: number;
  kind: "merged" | "done" | "failing";
  ref: string;
  number: number;
  /** The words after "#n". */
  text: string;
}

export interface TodayTally {
  merged: number;
  done: number;
  needs: number;
}

/**
 * The rail's events since `since` (local midnight), newest first: merged PRs, issues closed as done, and your PRs whose
 * checks fail now (at their last update). Reviews submitted today need review times the reading doesn't carry.
 */
export function todayEvents(items: readonly MineItem[], since: number): TodayEvent[] {
  const events: TodayEvent[] = [];
  for (const { entry } of items) {
    const { item } = entry;
    const closed = item.closed ?? 0;
    if (entry.reason === "merged" && closed >= since)
      events.push({ key: `merged:${item.ref}`, at: closed, kind: "merged", ref: item.ref, number: item.number, text: "merged" });
    else if (entry.reason === "done" && closed >= since) {
      const status = item.project?.status;
      const text = status ? `moved to ${status}` : "closed as done";
      events.push({ key: `done:${item.ref}`, at: closed, kind: "done", ref: item.ref, number: item.number, text });
    } else if (entry.reason === "checks-failing") {
      const failed = item.checks?.failed?.[0];
      const text = failed ? `${failed} failed` : "checks failed";
      events.push({ key: `failing:${item.ref}`, at: item.updated, kind: "failing", ref: item.ref, number: item.number, text });
    }
  }
  return events.sort((a, b) => b.at - a.at);
}

export function todayTally(items: readonly MineItem[], since: number): TodayTally {
  let merged = 0;
  let done = 0;
  for (const { entry } of items) {
    if ((entry.item.closed ?? 0) < since) continue;
    if (entry.reason === "merged") merged++;
    else if (entry.reason === "done") done++;
  }
  return { merged, done, needs: needsCount(items) };
}

/** The device's local midnight today, epoch ms ("Shipped today"). */
export function localMidnight(now = Date.now()): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** "owner/repo" → "repo" for a row's meta line. */
export function repoName(repo: string): string {
  const at = repo.indexOf("/");
  return at >= 0 ? repo.slice(at + 1) : repo;
}

/** The reason words a row's meta line shows (PLAN §1.4's table). `waits-on` shows its PR separately. */
export function reasonText(entry: MineEntry): string {
  const item = entry.item;
  switch (entry.reason) {
    case "review-requested":
      return "review requested";
    case "changes-requested":
      return "changes requested";
    case "checks-failing": {
      const failed = item.checks?.failed?.[0];
      return failed ? `${failed} failed` : "checks failing";
    }
    case "unresolved": {
      const count = item.unresolved ?? 0;
      return `${count} unresolved review thread${count === 1 ? "" : "s"}`;
    }
    case "ready":
      return "approved · ready to merge";
    case "assigned":
    case "waits-on":
      return "assigned to you";
    case "checks-running":
      return "checks running";
    case "draft":
      return "draft";
    case "in-review":
      return item.requested?.length ? `review required · requested from ${item.requested.join(", ")}` : "no review yet";
    case "approved-by-you":
      return item.author ? `by ${item.author} · you approved, not merged` : "you approved, not merged";
    case "merged":
      return "merged";
    case "done":
      return "done";
  }
}