// The Today rail beside My work on wide windows (main width ≥ 1100 pt): tally pills and today's events, derived from
// the My work reading (no extra read).
import { computed, View, type JSX } from "nsh";
import { ScrollArea, StatusBadge, UiText, cx, Icon } from "../../../ui";
import { clockTime } from "../../work/format";
import { WorkText } from "../../work/text";
import { boardLine } from "../line";
import { localMidnight, needsYouText, todayEvents, todayTally, type MineItem, type TodayEvent } from "../mine";

/** The main width from which My work shows the Today rail. */
export const TODAY_RAIL_MIN_WIDTH = 1100;
export const TODAY_RAIL_WIDTH = 300;

const TABULAR = { fontVariant: ["tabular-nums" as const] };

/** A failing event's red dot; a merge or a done item's purple glyph; a review or an update's muted one (colour is for status). */
function EventGlyph(props: { kind: TodayEvent["kind"] }) {
  return (
    <If when={props.kind !== "failing"} else={<View class="size-[6px] rounded-(--radius-round) bg-status-dot-danger" />}>
      <If
        when={props.kind === "merged" || props.kind === "done"}
        else={<Icon name={props.kind === "review" ? "message-square" : "refresh-cw"} size={13} color="foreground-muted" />}
      >
        <Icon name={props.kind === "merged" ? "git-merge" : "circle-check"} size={14} color="status-merged" />
      </If>
    </If>
  );
}

export function TodayRail(props: { items: readonly MineItem[]; login: string | null; updated: JSX.Element; onOpen: (ref: string) => void }) {
  const since = computed(() => localMidnight());
  const tally = computed(() => todayTally(props.items, since()));
  const events = computed(() => todayEvents(props.items, since(), props.login));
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
        <StatusBadge label={needsYouText(tally().needs)} variant="idle" />
      </View>
      <ScrollArea class="flex-1" contentClass="px-5 pb-6">
        <If
          when={events().length > 0}
          else={
            <WorkText size={boardLine("secondary")} color="foreground-muted">
              Nothing yet today
            </WorkText>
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
                <WorkText size={boardLine("secondary")} color="foreground-muted" class="w-[42px] pt-[1px]" style={TABULAR}>
                  {clockTime(event().at)}
                </WorkText>
                <View class="w-4 items-center pt-[3px]">
                  <EventGlyph kind={event().kind} />
                </View>
                <WorkText size={boardLine("primary")} color="foreground-secondary" class="min-w-0 flex-1">
                  {event().lead ? `${event().lead} ` : ""}
                  <WorkText size={boardLine("primary")} weight="medium" color="foreground">
                    {`#${event().number}`}
                  </WorkText>
                  {event().text ? " " + event().text : ""}
                </WorkText>
              </View>
            )}
          </Each>
        </If>
      </ScrollArea>
    </View>
  );
}