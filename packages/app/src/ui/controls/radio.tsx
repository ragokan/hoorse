// Radio groups with the WAI-ARIA keyboard: a roving tab stop on the checked option, the arrow keys move the focus
// to the next or previous option, wrapping, and check it.
import { split, View } from "nsh";
import {
  Radio as BaseRadio,
  RadioGroup as BaseRadioGroup,
  type RadioGroupProps as BaseRadioGroupProps,
  type RadioProps as BaseRadioProps,
} from "nsh/base";
import { Icon } from "../icons/Icon";
import { sizingClass } from "../mobile/sizing";
import { PRESSABLE_FOCUS_RING } from "./pressable";
import { cx } from "./shared";

export type RadioGroupProps = BaseRadioGroupProps;

/**
 * A set of `RadioOption`s, one stop of the keyboard focus (macOS): Tab enters at the checked option (the
 * first enabled one while none is); the arrow keys move the focus to the next or previous option, from
 * the last to the first and back, skipping disabled ones, and check it; Space checks the focused one.
 * `axis` picks the arrow pair (`vertical`: Up and Down; without it both). It lays nothing out: `class`
 * does (options are a column, gap 4: `gap-1`). Every `nsh/base` RadioGroup prop passes.
 */
export function RadioGroup(props: RadioGroupProps) {
  return <BaseRadioGroup {...props} />;
}

/**
 * The question option row (`optionItem`, the mockup's `.opt`): radius 8, 46 pt tall touch-sized, 10 in at the sides (9
 * inside its 1 pt ring), `surface2` hovered, 0.9 opacity pressed; chosen (a radio's `checked`, a checkbox Pressable's
 * `selected`) a `selection-tint` fill (the accent at 8 %, neutral in Pro Dark) inside a 35 % `selection-border` ring.
 */
export const RADIO_OPTION_CLASS = `flex-row items-center rounded-(--radius-control) border border-transparent px-[9px] py-2 hover:bg-surface2 active:opacity-90 checked:border-selection-border checked:bg-selection-tint selected:border-selection-border selected:bg-selection-tint ${sizingClass("min-h", { touch: 46, pointer: 32 })}`;

export interface RadioOptionProps extends Omit<BaseRadioProps, "class" | "onChange"> {
  /** The caller's look and layout (`RADIO_OPTION_CLASS`); `hover:`, `active:`, `checked:`, `disabled:` and `focus-visible:` classes follow. */
  class?: string;
  /** It asks to be checked: a press, Space or Return, or an arrow key of its group moved the focus here. */
  onSelect?: () => void;
}

/**
 * One option of a `RadioGroup` with the caller's content (put a `RadioIndicator` in it for the
 * dot). The app owns the value: pass `checked` and set it in `onSelect`. Every `nsh/base` Radio prop
 * passes through (`checked`, `disabled`, `accessibilityLabel`, `hitSlop`, `ref` for `focus()`, ...).
 */
export function RadioOption(props: RadioOptionProps) {
  const [own, rest] = split(props, ["class", "onSelect"]);
  return (
    <BaseRadio
      {...rest}
      class={cx(PRESSABLE_FOCUS_RING.outside, own.class)}
      onChange={(e) => {
        if (e.checked) own.onSelect?.();
      }}
    />
  );
}

const INDICATOR_BOX = "mt-px size-5 items-center justify-center";
const INDICATOR_SHAPE = { radio: "rounded-(--radius-control)", checkbox: "rounded-(--radius-legacy-4)" } as const;
const INDICATOR_STATE = {
  // The mockup's `.opt .rd`: a 1.6 pt ring, the text colour at 30 %.
  off: "border-[1.6px] border-foreground/30 bg-transparent",
  // Ink & Signal: a checked radio is a 6 pt accent ring around the row's own fill (the mockup's `.opt.sel .rd`).
  radio: "border-[6px] border-accent",
  checkbox: "border border-accent bg-accent",
} as const;

export interface RadioIndicatorProps {
  checked: boolean;
  /** `radio` (default): a thick `accent` ring once checked; `checkbox`: a radius-4 box filled `accent` with a check. */
  kind?: "radio" | "checkbox";
}

/**
 * The selection control (the mockup's `.rd`): 20 pt, 1 pt border `foreground-muted`, an `accent` ring (radio) or box
 * (checkbox) once checked, 1 pt down to sit on a 22 pt label's first line.
 */
export function RadioIndicator(props: RadioIndicatorProps) {
  const kind = () => props.kind ?? "radio";
  return (
    <View class={cx(INDICATOR_BOX, INDICATOR_SHAPE[kind()], props.checked ? INDICATOR_STATE[kind()] : INDICATOR_STATE.off)}>
      <If when={props.checked && kind() === "checkbox"}>
        <Icon name="check" size={12} color="accent-foreground" />
      </If>
    </View>
  );
}