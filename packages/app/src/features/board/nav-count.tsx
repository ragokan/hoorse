// The sidebar Board row's Needs you count, in its label and tooltip (it draws no number) (PLAN §1.4, §1.7): Needs you after promotion, read with `board.mine` every 5 minutes
// while the app is in front, the reader host is connected and the row is visible. A hidden row isn't mounted, so it
// reads nothing; a closed sidebar reads nothing either. Between reads the row keeps the last count, and the promoted
// part follows the session catalog live.
import { computed, untracked, type Accessor } from "nsh";
import { pollWhileAppDataActive } from "../../app";
import { sidebarOpen } from "../../app/layout/panel-state";
import { useCore, type Core } from "../../core";
import { needsCount, needsYouText, promoteNeeds } from "./mine";
import { sessionsByRef } from "./sessions";
import { BOARD_NAV_POLL_MS, boardReaderHost, mineReading, readMineIfOlder } from "./store";

/** The Needs you count of the reader host's last reading (tracked); null while unknown, outdated or gh can't read. */
export function boardNeedsCount(core: Core, index: Accessor<ReturnType<typeof sessionsByRef>>): number | null {
  const reading = mineReading(boardReaderHost(core)?.id ?? null)?.value;
  if (!reading || reading.gh !== "ok") return null;
  return needsCount(promoteNeeds(reading.entries, index()));
}

/** Keeps the count fresh while the row or strip button shows (a component body owns the poll). */
export function useBoardNavCount(): Accessor<number | null> {
  const core = useCore();
  const host = computed(() => boardReaderHost(core));
  pollWhileAppDataActive(
    () => {
      const reader = untracked(host);
      return reader ? readMineIfOlder(reader, BOARD_NAV_POLL_MS) : undefined;
    },
    BOARD_NAV_POLL_MS,
    { actively: true, when: () => host() !== null && sidebarOpen() },
  );
  const index = computed(() => sessionsByRef(core));
  return computed(() => boardNeedsCount(core, index));
}

/** The nav label with the count: "Board · 2 need you" while above 0 (the row's and the strip button's tooltip and label). */
export function boardNavLabel(label: string, count: number | null): string {
  return count ? `${label} · ${needsYouText(count)}` : label;
}

