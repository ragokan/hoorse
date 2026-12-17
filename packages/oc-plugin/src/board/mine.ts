// My work: the six searches' items, each placed in the one group of the first rule that matches (§1.4).
// Pure: the reader hands over parsed items and gets the entries back.
import type { BoardItem, MineEntry, MineGroup, MineReason } from "./shared";
import type { MineAlias } from "./query";

export type MineLists = Partial<Record<MineAlias, readonly BoardItem[]>>;

interface Seen {
  item: BoardItem;
  from: Set<MineAlias>;
}

const ORDER: MineGroup[] = ["needs", "waiting", "approved", "shipped"];

const isOpen = (item: BoardItem) => item.state === "open" || item.state === "draft";

/** The open pull request that closes an issue, if one does. */
function openPull(item: BoardItem): string | undefined {
  return item.closedBy?.find((pull) => pull.state === "open" || pull.state === "draft")?.ref;
}

interface Placement {
  group: MineGroup;
  reason: MineReason;
  waitsOn?: string;
}

/** Rules 2–5: your open pull request that needs you. */
function mineNeeds(item: BoardItem): Placement | undefined {
  if (item.state !== "draft" && item.review === "changes")
    return { group: "needs", reason: "changes-requested" };
  if (item.checks?.state === "fail") return { group: "needs", reason: "checks-failing" };
  if ((item.unresolved ?? 0) > 0) return { group: "needs", reason: "unresolved" };
  // No checks at all (a repository without CI) don't hold a merge back.
  const checked = item.checks === undefined || item.checks.state === "pass";
  if (item.state !== "draft" && item.review === "approved" && item.merge === "ready" && checked)
    return { group: "needs", reason: "ready" };
  return undefined;
}

/** Rules 8–10: your open pull request that waits on others. */
function mineWaits(item: BoardItem): Placement {
  if (item.checks?.state === "pending") return { group: "waiting", reason: "checks-running" };
  if (item.state === "draft") return { group: "waiting", reason: "draft" };
  return { group: "waiting", reason: "in-review" };
}

/** Rules 12 and 13. */
function shipped(from: ReadonlySet<MineAlias>): Placement | undefined {
  if (from.has("done")) return { group: "shipped", reason: "done" };
  if (from.has("merged")) return { group: "shipped", reason: "merged" };
  return undefined;
}

function placeIssue(item: BoardItem, from: ReadonlySet<MineAlias>): Placement | undefined {
  if (!isOpen(item) || !from.has("assigned")) return shipped(from);
  // 7, else 6
  const waitsOn = openPull(item);
  return waitsOn
    ? { group: "waiting", reason: "waits-on", waitsOn }
    : { group: "needs", reason: "assigned" };
}

function placePull(item: BoardItem, from: ReadonlySet<MineAlias>): Placement | undefined {
  if (!isOpen(item)) return shipped(from);
  // 1
  if (from.has("requested")) return { group: "needs", reason: "review-requested" };
  if (from.has("authored")) return mineNeeds(item) ?? mineWaits(item);
  // 11
  if (from.has("reviewed") && item.viewerReview === "approved")
    return { group: "approved", reason: "approved-by-you" };
  // A pull request assigned to you that no rule above placed.
  if (from.has("assigned")) return { group: "needs", reason: "assigned" };
  return undefined;
}

/** The first rule that matches an item, top to bottom (the table in the plan, §1.4); undefined when none does. */
function place({ item, from }: Seen): Placement | undefined {
  return item.kind === "pr" ? placePull(item, from) : placeIssue(item, from);
}

const byUpdated = (a: MineEntry, b: MineEntry) =>
  b.item.updated - a.item.updated || a.item.ref.localeCompare(b.item.ref);
const byShipped = (a: MineEntry, b: MineEntry) =>
  (b.item.closed ?? b.item.updated) - (a.item.closed ?? a.item.updated) ||
  a.item.ref.localeCompare(b.item.ref);

/**
 * Group the items by the plan's rules. Needs, waiting and approved are newest update first; shipped is
 * the newest ship first, each shipped issue followed by the merged pull requests that closed it.
 */
export function groupMine(lists: MineLists): MineEntry[] {
  const seen = new Map<string, Seen>();
  for (const alias of Object.keys(lists) as MineAlias[]) {
    for (const item of lists[alias] ?? []) {
      const key = item.ref.toLowerCase();
      const entry = seen.get(key);
      if (entry) entry.from.add(alias);
      else seen.set(key, { item, from: new Set([alias]) });
    }
  }
  const entries: MineEntry[] = [];
  for (const entry of seen.values()) {
    const placement = place(entry);
    if (!placement) continue;
    const { group, reason, waitsOn } = placement;
    entries.push({ item: entry.item, group, reason, ...(waitsOn ? { waitsOn } : {}) });
  }

  // A merged pull request nests under the shipped issue it closes.
  const issues = new Map(
    entries
      .filter((entry) => entry.reason === "done")
      .map((entry) => [entry.item.ref.toLowerCase(), entry]),
  );
  for (const entry of entries) {
    if (entry.reason !== "merged") continue;
    const parent = entry.item.closes?.map((ref) => issues.get(ref.toLowerCase())).find(Boolean);
    if (parent) entry.parent = parent.item.ref;
  }

  const result: MineEntry[] = [];
  for (const group of ORDER) {
    const members = entries.filter((entry) => entry.group === group);
    if (group !== "shipped") {
      result.push(...members.sort(byUpdated));
      continue;
    }
    const children = new Map<string, MineEntry[]>();
    for (const entry of members) {
      if (!entry.parent) continue;
      const key = entry.parent.toLowerCase();
      children.set(key, [...(children.get(key) ?? []), entry]);
    }
    for (const entry of members.filter((member) => !member.parent).sort(byShipped)) {
      result.push(entry);
      result.push(...(children.get(entry.item.ref.toLowerCase())?.sort(byShipped) ?? []));
    }
  }
  return result;
}

/** Distinct repositories among entries, case-insensitively. */
export function repoCount(entries: readonly MineEntry[]): number {
  return new Set(entries.map((entry) => entry.item.repo.toLowerCase())).size;
}
