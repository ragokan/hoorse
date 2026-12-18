// A row of choices whose every segment is its own press area: 44 pt on touch, 32 on a pointer. The shared
// SegmentedControl's segments are 38 pt tall everywhere (its row is 44), so the Trustme sheets use this instead.
import { View } from "nsh";
import { cx, Pressable, sizingClass, UiText } from "../../../ui";

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  testID?: string;
}

export function Segments<T extends string>(props: {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  testID?: string;
}) {
  return (
    <View class="flex-row flex-wrap items-center gap-1" accessibilityLabel={props.label} testID={props.testID}>
      <Each of={props.options as SegmentOption<T>[]} key={(option) => option.value}>
        {(option) => {
          const selected = () => option().value === props.value;
          return (
            <Pressable
              role="button"
              accessibilityLabel={option().label}
              accessibilityState={{ selected: selected() }}
              testID={option().testID}
              class={cx(
                "items-center justify-center rounded-(--radius-control) px-3",
                sizingClass("min-h", { touch: 44, pointer: 32 }),
                selected() ? "bg-surface3" : "hover:bg-surface2 active:bg-surface3",
              )}
              onPress={() => {
                if (!selected()) props.onChange(option().value);
              }}
            >
              <UiText control size="base" color={selected() ? "foreground" : "foreground-muted"} numberOfLines={1}>
                {option().label}
              </UiText>
            </Pressable>
          );
        }}
      </Each>
    </View>
  );
}