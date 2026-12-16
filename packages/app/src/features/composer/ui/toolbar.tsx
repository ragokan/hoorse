// The composer toolbar's pieces: the pill trigger the model, thinking and mode controls share
// (toolbar surface, pointer sizing) and the thinking, speed and mode lists (Combobox with a leading
// glyph, ComboboxItem).
import { type JSX, View, type ViewRef } from "nsh";
import { isCompact, isNative } from "../../../app";
import { cx, Icon, type IconName, Select, TooltipContent, UiText, type UiTextProps } from "../../../ui";
import { composerToolbarGeometry, TOOLBAR_PILL_GAP, touchComposerControls, type ToolbarLabelSize } from "../logic/geometry";

/**
 * A picker's value step: the `picker` step (14 pt) on pointer and touch layouts, or on the pointer New session
 * screen the composer input's own `content` step (15.5 pt). Touch layouts always keep `picker`.
 */
export function toolbarLabelSize(labelSize: ToolbarLabelSize = "picker"): "picker" | "content" {
  return touchComposerControls() ? "picker" : labelSize;
}

/**
 * The toolbar pickers' one shared label style (the reasoning picker's): the picker label step (`picker` 14 pt, or
 * `content` 15.5 pt on the pointer New session screen), book weight (450), `foreground-secondary`, untracked.
 * Model, reasoning and access values all take it, so none stands out or looks heavier than another.
 */
export function toolbarLabelProps(labelSize: ToolbarLabelSize = "picker"): Pick<UiTextProps, "size" | "color" | "weight"> {
  return { size: toolbarLabelSize(labelSize), color: "foreground-secondary", weight: "book" };
}

/**
 * The toolbar control (toolbarControl, the mockup's `.pk`): 28 tall pointer-sized, 32 touch-sized, 8 px label padding,
 * gap 6, radius 8, `surface2` while hovered, pressed or open; the glyph 15 pointer picker / 17 pointer content / 16
 * touch `foreground-muted` (Claude's mark in the orange), the value and its thinking suffix in `toolbarLabelProps()`
 * (the shared picker style: `foreground-secondary`, book (450), the picker label step), the caret 13 pointer picker /
 * 14 pointer content / 12 touch `foreground-muted`. It takes its press from the Select or
 * Popover unless it opens the compact dialog itself. Its touch press area is 44 pt tall (6 pt of slop above and below);
 * no side slop, so neighbouring pills' slops stay clear.
 */
export function ToolbarPill(props: {
  icon?: IconName;
  value: string;
  accessibilityLabel?: string;
  tooltip?: string;
  tooltipKeys?: string[];
  open?: boolean;
  disabled?: boolean;
  iconOnly?: boolean;
  showCaret?: boolean;
  thinking?: string;
  /** The label step: the in-session picker sizes (default) or the New session screen's content-size labels. */
  labelSize?: ToolbarLabelSize;
  onPress?: () => void;
  /** The pill's view (the model picker measures the room above it). */
  ref?: (node: ViewRef) => void;
  testID?: string;
}) {
  const touch = touchComposerControls;
  const geometry = () => composerToolbarGeometry(touch(), isCompact(), props.labelSize);
  const glyph = () => (props.iconOnly ? geometry().iconGlyph : geometry().glyph);
  const slop = () => geometry().slop;
  return (
    <View
      ref={props.ref}
      class={cx(
        "group min-w-0 shrink flex-row items-center rounded-(--radius-control) px-2",
        "hover:bg-surface2 active:bg-surface2 aria-expanded:bg-surface2 disabled:opacity-50",
        props.open && "bg-surface2",
        props.disabled && "opacity-50",
        props.onPress && "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-bright",
        props.iconOnly && "shrink-0 justify-center px-0",
      )}
      style={{ height: geometry().disc, width: props.iconOnly ? geometry().disc : undefined, gap: TOOLBAR_PILL_GAP }}
      hitSlop={slop() === undefined ? undefined : { top: slop(), bottom: slop() }}
      role={props.onPress ? "button" : undefined}
      disabled={props.onPress ? props.disabled : undefined}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityState={props.onPress ? { expanded: !!props.open } : undefined}
      testID={props.testID}
      onPress={props.onPress}
      tooltip={
        props.tooltip && !isNative ? (
          <TooltipContent label={props.tooltip} keys={props.tooltipKeys} placement="top" offset={8} />
        ) : undefined
      }
    >
      {/* The glyph's slot is the glyph itself (one view); a pill without one keeps the empty slot. */}
      <If when={props.icon} else={<View class="shrink-0" style={{ width: glyph(), height: glyph() }} />}>
        {(icon) => <Icon name={icon()} size={glyph()} color={icon() === "claude" ? "status-warning" : touch() && props.iconOnly ? "foreground" : "foreground-muted"} class="shrink-0" />}
      </If>
      <If when={!props.iconOnly}>
        <UiText {...toolbarLabelProps(props.labelSize)} numberOfLines={1} class="min-w-0 shrink">
          {props.value}
        </UiText>
        <If when={props.thinking}>
          <UiText {...toolbarLabelProps(props.labelSize)} numberOfLines={1} class="shrink-0" testID="combined-model-selector-thinking-label">
            {props.thinking}
          </UiText>
        </If>
      </If>
      <If when={props.showCaret}>
        <Icon name="chevron-down" size={geometry().caret} color="foreground-muted" class="shrink-0" />
      </If>
    </View>
  );
}

export interface ToolbarSelectOption {
  value: string;
  label: string;
  /** A 16 pt leading glyph in `foreground` (ThinkingComboboxOption, ModeComboboxOption). */
  icon?: IconName;
  description?: string;
  /** Show the description under the label instead of after it. */
  descriptionBelow?: boolean;
}

/**
 * A toolbar combobox (`desktopPlacement="top-start"` with a min width):
 * src/ui's Select opening above the pill, with the toolbar pill as its trigger.
 */
export function ToolbarSelect(props: {
  options: readonly ToolbarSelectOption[];
  value: string | null;
  onChange: (value: string) => void;
  minWidth: number;
  trigger: JSX.Element;
  accessibilityLabel: string;
  disabled?: boolean;
  testID?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <Select
      options={props.options.map((option) => ({
        value: option.value,
        label: option.label,
        description: option.description,
        descriptionBelow: option.descriptionBelow,
        leading: option.icon ? <Icon name={option.icon} size={16} color="foreground" /> : undefined,
      }))}
      value={props.value}
      onChange={props.onChange}
      onOpenChange={props.onOpenChange}
      accessibilityLabel={props.accessibilityLabel}
      disabled={props.disabled}
      testID={props.testID}
      placement="top"
      align="start"
      // computeCollisionPadding: 16 from the window's edges.
      margin={16}
      popupMinWidth={props.minWidth}
      trigger={props.trigger}
    />
  );
}
