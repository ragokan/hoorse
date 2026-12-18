// The sidebar Board row's count (PLAN §1.4, §1.7): Needs you after promotion, read with `board.mine` every 5 minutes
// while the app is in front, the reader host is connected and the row is visible. A hidden row isn't mounted, so it
// reads nothing; a closed sidebar reads nothing either. Between reads the row keeps the last count, and the promoted
// part follows the session catalog live.
import { computed, untracked, View, type Accessor } from "nsh";
import { pollWhileAppDataActive } from "../../app";
import { sidebarOpen } from "../../app/layout/panel-state";
import { useCore, type Core } from "../../core";
import { UiText } from "../../ui";
import { needsCount, promoteNeeds } from "./mine";
import { sessionsByRef } from "./sessions";
import { BOARD_NAV_POLL_MS, boardReaderHost, mineReading, readMineIfOlder } from "./store";

const TABULAR = { fontVariant: ["tabular-nums" as const] };

/** The Needs you count of the reader host's last reading (tracked); null while unknown, outdated or gh can't read. */
export function boardNeedsCount(core: Core, index: Accessor<ReturnType<typeof sessionsByRef>>): number | null {
  const reading = mineReading(boardReaderHost(core)?.id ?? null)?.value;
  if (!reading || reading.gh !== "ok") return null;
  return needsCount(promoteNeeds(reading.entries, index()));
}

/** Keeps the count fresh while the row shows (a component body owns the poll). */
function useNavCount(): Accessor<number | null> {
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

/** The row's trailing count: the needs-you dot and the number; nothing at 0 or while unknown. `dot`: the strip's dot alone. */
export function BoardNavCount(props: { dot?: boolean }) {
  const count = useNavCount();
  return (
    <If when={(count() ?? 0) > 0}>
      <If
        when={props.dot}
        else={
          <View class="shrink-0 flex-row items-center gap-1 pr-2" testID="sidebar-board-count" accessibilityLabel={`${count()} need you`}>
            <View class="size-[6px] rounded-(--radius-round) bg-accent" />
            <UiText size="sm" weight="book" color="foreground-muted" style={TABULAR}>
              {String(count())}
            </UiText>
          </View>
        }
      >
        <View class="absolute right-[3px] top-[3px] size-[6px] rounded-(--radius-round) bg-accent" testID="sidebar-board-dot" />
      </If>
    </If>
  );
}