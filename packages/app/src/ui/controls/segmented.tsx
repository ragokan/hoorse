import type { Edges } from "nsh";
import { Toggle, ToggleGroup } from "nsh/base";
import { controlSizing, type ControlSizing } from "../mobile/sizing";
import { Icon, type IconName } from "../icons/Icon";
import { UiText } from "../text";
import { cx, FOCUS_RING } from "./shared";
import { verticalHitSlop } from "./hit-slop";

export type SegmentedSize = "xs" | "sm" | "md";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: IconName;
  /** Draw only the icon; `label` is then what screen readers say. */
  iconOnly?: boolean;
  disabled?: boolean;
  testID?: string;
}

const CONTAINER: Record<SegmentedSize, string> = { xs: "min-h-[30px]", sm: "min-h-8", md: "min-h-11" };
/** Segment: min height 26 / 28 / 38, padding-x 8 / 8 / 12, radius 8 (`segmentedSegment*`). */
const SEGMENT: Record<SegmentedSize, string> = {
  xs: "min-h-[26px] px-2 rounded-(--radius-control)",
  sm: "min-h-7 px-2 rounded-(--radius-control)",
  md: "min-h-[38px] px-3 rounded-(--radius-control)",
};
const ICON: Record<SegmentedSize, number> = { xs: 12, sm: 14, md: 16 };
/** The segment's frame height, as `SEGMENT` sets it. */
const SEGMENT_FRAME: Record<SegmentedSize, number> = { xs: 26, sm: 28, md: 38 };

/**
 * A segment's hit slop: its top and bottom reach the press floor (44 pt touch, 28 pt pointer, from the shared
 * `verticalHitSlop`), so the pill keeps its frame. Only the vertical sides grow, so neighbouring segments never meet.
 */
export function segmentHitSlop(size: SegmentedSize, sizing: ControlSizing = controlSizing()): Partial<Edges> {
  return verticalHitSlop(SEGMENT_FRAME[size], sizing);
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  size?: SegmentedSize;
  /** Wrap onto more lines. */
  wrap?: boolean;
  testID?: string;
}

/**
 * A segmented control: transparent row, gap 4; segments `foreground-muted` text, `surface2`
 * on hover, `surface3` pressed and selected (`foreground` text and glyph), half opacity disabled. A `ToggleGroup`
 * of `Toggle`s (nsh/base): one Tab stop, the arrow keys move between the segments, a toolbar for screen readers.
 */
export function SegmentedControl<T extends string>(props: SegmentedControlProps<T>) {
  const size = () => props.size ?? "md";
  return (
    <ToggleGroup
      axis="horizontal"
      class={cx("flex-row items-center gap-1 bg-transparent p-0", CONTAINER[size()], props.wrap && "flex-wrap")}
      testID={props.testID}
    >
      <Each of={props.options as SegmentedOption<T>[]} key={(option) => option.value}>
        {(option) => {
          const selected = () => option().value === props.value;
          return (
            <Toggle
              pressed={selected()}
              disabled={option().disabled}
              testID={option().testID}
              accessibilityLabel={option().iconOnly ? option().label : undefined}
              hitSlop={segmentHitSlop(size())}
              class={cx(
                "group shrink-0 flex-row items-center justify-center gap-1 disabled:opacity-50",
                SEGMENT[size()],
                "hover:bg-surface2 active:bg-surface3 aria-pressed:bg-surface3",
                FOCUS_RING,
              )}
              onChange={() => {
                if (option().disabled || option().value === props.value) return;
                props.onChange(option().value);
              }}
            >
              <If when={option().icon}>
                {(icon) => <Icon name={icon()} size={ICON[size()]} color={selected() ? "foreground" : "foreground-muted"} />}
              </If>
              <If when={!option().iconOnly}>
                <UiText control size={size() === "xs" ? "sm" : "base"} color={selected() ? "foreground" : "foreground-muted"} numberOfLines={1}>
                  {option().label}
                </UiText>
              </If>
            </Toggle>
          );
        }}
      </Each>
    </ToggleGroup>
  );
}