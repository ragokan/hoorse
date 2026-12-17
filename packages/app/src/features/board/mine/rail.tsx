// The Today rail beside My work on wide windows (main width ≥ 1100 pt): tally pills and today's events, derived from
// the My work reading (no extra read).
import { computed, View, type JSX } from "nsh";
import { ScrollArea, StatusBadge, UiText, cx, Icon } from "../../../ui";
import { clockTime } from "../../work/format";
import { localMidnight, todayEvents, todayTally, type MineItem, type TodayEvent } from "../mine";

/** The main width from which My work shows the Today rail. */
export const TODAY_RAIL_MIN_WIDTH = 1100;
export const TODAY_RAIL_WIDTH = 300;

const TABULAR = { fontVariant: ["tabular-nums" as const] };

function EventGlyph(props: { kind: TodayEvent["kind"] }) {
  return (
    <If
      when={props.kind !== "failing"}
      else={<View class="size-[6px] rounded-(--radius-round) bg-status-dot-danger" />}
    >
      <Icon name={props.kind === "merged" ? "git-merge" : "circle-check"} size={14} color="status-merged" />
    </If>
  );
}

export function TodayRail(props: { items: readonly MineItem[]; updated: JSX.Element; onOpen: (ref: string) => void }) {
  const since = computed(() => localMidnight());
  const tally = computed(() => todayTally(props.items, since()));
  const events = computed(() => todayEvents(props.items, since()));
  return (
    <View class="h-full border-l border-border" style={{ width: TODAY_RAIL_WIDTH }} testID="board-today">
      <View class="h-[34px] flex-row items-center gap-2 px-5 pt-2">
        <UiText size="xs" weight="medium" color="foreground-secondary" class="flex-1">
          Today
        </UiText>
        {props.updated}
      </View>
      <View class="mb-3 mt-1 flex-row flex-wrap gap-1.5 px-5" testID="board-today-tally">
        <StatusBadge label={`${tally().merged} merged`} variant="muted" />
        <StatusBadge label={`${tally().done} done`} variant="success" />
        <StatusBadge label={`${tally().needs} need you`} variant="idle" />
      </View>
      <ScrollArea class="flex-1" contentClass="px-5 pb-6">
        <If
          when={events().length > 0}
          else={
            <UiText size="xs" color="foreground-muted">
              Nothing yet today
            </UiText>
          }
        >
          <Each of={events()} key={(event) => event.key}>
            {(event) => (
              <View
                role="button"
                focusable
                class={cx("flex-row gap-2.5 rounded-(--radius-control) py-1.5")}
                testID={`board-today-${event().key}`}
                onPress={() => props.onOpen(event().ref)}
              >
                <UiText size="xs" color="foreground-muted" class="w-[38px] pt-[1px]" style={TABULAR}>
                  {clockTime(event().at)}
                </UiText>
                <View class="w-4 items-center pt-[3px]">
                  <EventGlyph kind={event().kind} />
                </View>
                <UiText size="xs" color="foreground-secondary" class="min-w-0 flex-1">
                  <UiText size="xs" weight="medium" color="foreground">
                    {`#${event().number}`}
                  </UiText>
                  {" " + event().text}
                </UiText>
              </View>
            )}
          </Each>
        </If>
      </ScrollArea>
    </View>
  );
}