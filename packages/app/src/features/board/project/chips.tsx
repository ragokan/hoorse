// Phone status chips: one chip per Status column with its count under the current filter, in the field's
// order. The row scrolls sideways; the board below shows one column and never scrolls sideways.
import { ScrollArea, Pressable, StatusDot, UiText, cx, verticalHitSlop } from "../../../ui";
import { View, type JSX } from "nsh";
import type { ProjectColumnModel } from "./model";
import { columnSlug, statusColor } from "./model";
import { TABULAR } from "./tab";

const CHIP_HEIGHT = 32;

export function ProjectChips(props: {
  columns: ProjectColumnModel[];
  selected: string | null;
  onSelect: (option: string | null) => void;
}): JSX.Element {
  return (
    <ScrollArea
      horizontal
      scrollbar={false}
      class="shrink-0"
      contentClass="flex-row items-center gap-2 px-3 py-2"
      testID="project-chips"
    >
      <Each of={props.columns} key={(column) => column.column.option ?? "none"}>
        {(column) => {
          const option = () => column().column.option;
          const on = () => option() === props.selected;
          return (
            <Pressable
              role="button"
              accessibilityState={{ selected: on() }}
              accessibilityLabel={`${column().column.name} ${column().count}`}
              testID={`project-chip-${columnSlug(column().column.name)}`}
              hitSlop={verticalHitSlop(CHIP_HEIGHT, "touch")}
              focusRing="inside"
              class={cx(
                "min-h-[32px] shrink-0 flex-row items-center gap-[6px] rounded-(--radius-control) border border-border-over-page px-3",
                on() ? "bg-surface3" : "bg-surface1",
              )}
              onPress={() => props.onSelect(option())}
            >
              <StatusDot color={statusColor(column().column.color)} size={7} />
              <UiText control size="sm" weight="medium" color={on() ? "foreground" : "foreground-secondary"} numberOfLines={1}>
                {column().column.name}
              </UiText>
              <UiText control size="sm" color="foreground-muted" style={TABULAR} numberOfLines={1}>
                {column().count}
              </UiText>
            </Pressable>
          );
        }}
      </Each>
    </ScrollArea>
  );
}