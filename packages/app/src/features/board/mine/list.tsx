// My work as one virtualized List: each group's header row, then its rows (PLAN §1.13, performance). The same list
// serves the wide window and the phone; the phone's rows wrap their titles to two lines and drop the trailing figures.
import { computed, List, View } from "nsh";
import type { MineGroup } from "@hoorse/protocol/board";
import { describeCompactTimeAgo, nowMinute } from "../../../core";
import { cx, Icon, UiText } from "../../../ui";
import { filterMine } from "../filters/apply";
import { BoardNothingMatches } from "../filters/empty";
import { boardFilter } from "../filters/state";
import { MINE_GROUP_TITLES, mineRows, type MineItem, type MineRow } from "../mine";
import { MineRowView } from "./row";

function GroupGlyph(props: { group: MineGroup }) {
  return (
    <If
      when={props.group !== "needs"}
      else={<View class="size-[6px] rounded-(--radius-round) bg-accent" />}
    >
      <Icon
        name={props.group === "waiting" ? "clock" : props.group === "approved" ? "check" : "git-merge"}
        size={13}
        color="foreground-muted"
      />
    </If>
  );
}

function GroupHeader(props: { row: Extract<MineRow, { type: "header" }> }) {
  return (
    <View
      class="h-[34px] flex-row items-center gap-2 px-2"
      accessibilityLabel={`${MINE_GROUP_TITLES[props.row.group]}, ${props.row.count}`}
      testID={`board-group-${props.row.group}`}
    >
      <GroupGlyph group={props.row.group} />
      <UiText size="xs" weight="medium" color="foreground-secondary">
        {MINE_GROUP_TITLES[props.row.group]}
      </UiText>
      <UiText size="xs" color="foreground-muted">
        {String(props.row.count)}
      </UiText>
      <If when={props.row.oldest}>
        {(oldest) => (
          <UiText size="xs" color="foreground-muted" class="ml-auto">
            {`oldest ${describeCompactTimeAgo(oldest(), nowMinute()).label}`}
          </UiText>
        )}
      </If>
    </View>
  );
}

export function MineList(props: { hostId: string; items: readonly MineItem[]; login: string | null; compact: boolean; onOpen: (ref: string) => void }) {
  const rows = computed(() => mineRows(filterMine(props.items, boardFilter("mine"))));
  return (
    <If when={rows().length > 0} else={<BoardNothingMatches view="mine" />}>
    <List
      each={rows()}
      keyExtractor={(row) => row.key}
      estimatedItemSize={52}
      style={{ flex: 1, minHeight: 0 }}
      contentClass={cx("pb-6", props.compact ? "px-2 pt-1" : "px-4 pt-2")}
      testID="board-mine-list"
    >
      {(row) => (
        <If
          when={row().type === "item" ? (row() as Extract<MineRow, { type: "item" }>) : undefined}
          else={<GroupHeader row={row() as Extract<MineRow, { type: "header" }>} />}
        >
          {(item) => (
            <MineRowView hostId={props.hostId} item={item().item} login={props.login} nested={item().nested} compact={props.compact} onOpen={props.onOpen} />
          )}
        </If>
      )}
    </List>
    </If>
  );
}