// The phone's chip row over one list (PLAN-v2 §1.13): one chip per column or stage with its count, the selected one
// filled. The row scrolls sideways; the list below shows the selected chip's items. Project, Sessions and Pull
// requests each map their columns to chips.
import { View, type JSX } from "nsh";
import { cx, Pressable, ScrollArea, StatusDot, UiText, verticalHitSlop, type ColorToken } from "../../ui";
import { TABULAR } from "./project/tab";

const CHIP_HEIGHT = 32;

export interface BoardChip {
  id: string;
  name: string;
  count: number;
  /** The dot before the name; none without it. */
  tone?: ColorToken;
  testID?: string;
}

export function BoardChips(props: {
  chips: BoardChip[];
  selected: string | null;
  onSelect: (id: string) => void;
  testID: string;
}): JSX.Element {
  return (
    <ScrollArea horizontal scrollbar={false} class="shrink-0" contentClass="flex-row items-center gap-2 px-3 py-2" testID={props.testID}>
      <Each of={props.chips} key={(chip) => chip.id}>
        {(chip) => {
          const on = () => chip().id === props.selected;
          return (
            <Pressable
              role="button"
              accessibilityState={{ selected: on() }}
              accessibilityLabel={`${chip().name} ${chip().count}`}
              testID={chip().testID}
              hitSlop={verticalHitSlop(CHIP_HEIGHT, "touch")}
              focusRing="inside"
              class={cx(
                "min-h-[32px] shrink-0 flex-row items-center gap-[6px] rounded-(--radius-control) border border-border-over-page px-3",
                on() ? "bg-surface3" : "bg-surface1",
              )}
              onPress={() => props.onSelect(chip().id)}
            >
              <If when={chip().tone}>{(tone) => <StatusDot color={tone()} size={7} />}</If>
              <UiText control size="sm" weight="medium" color={on() ? "foreground" : "foreground-secondary"} numberOfLines={1}>
                {chip().name}
              </UiText>
              <UiText control size="sm" color="foreground-muted" style={TABULAR} numberOfLines={1}>
                {chip().count}
              </UiText>
            </Pressable>
          );
        }}
      </Each>
    </ScrollArea>
  );
}