// What needs you on the device (PLAN §1.4): the plugin groups the user's items (`board.mine`); here an item a session
// links with open needs moves to Needs you. Pure: the nav count memoes it.
import type { MineEntry } from "@hoorse/protocol/board";
import type { BoardSession } from "./sessions";

/** A linked session's newest open need. */
export interface PromotedNeed {
  title: string;
  created: number;
  session: BoardSession;
}

/** An entry after promotion, and the need that moved it. */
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

/** A Needs you count, as text: "1 needs you", "2 need you". */
export function needsYouText(count: number): string {
  return `${count} ${count === 1 ? "needs" : "need"} you`;
}

/** The device's local midnight today, epoch ms (`board.mine`'s `since`). */
export function localMidnight(now = Date.now()): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}