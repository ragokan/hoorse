import { type JSX } from "nsh";
import { Switch as BaseSwitch } from "nsh/base";
import { EASING, MOTION } from "../motion";
import { cx, FOCUS_RING } from "./shared";

export interface SwitchProps {
  checked: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  /** A label after the track. */
  children?: JSX.Element;
}

/**
 * A switch: a 34×20 track (`surface3` off, `accent` on), a 16 pt thumb
 * (`palette-white` off, `accent-foreground` on) with a small shadow travelling 14 pt, 180 ms ease-in-out;
 * the control is 32 tall with an 8 pt hit slop; half opacity disabled.
 */
export function Switch(props: SwitchProps) {
  const timing = { transitionDuration: MOTION.switchToggle, transitionTimingFunction: EASING.switch };
  return (
    <BaseSwitch
      checked={props.checked}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      testID={props.testID}
      hitSlop={8}
      class={cx("min-h-8 flex-row items-center justify-center gap-2 disabled:opacity-50", FOCUS_RING)}
      trackClass="h-5 w-[34px] justify-center rounded-(--radius-control) bg-surface3 p-0.5 transition-colors checked:bg-accent"
      trackStyle={timing}
      thumbClass="size-4 rounded-(--radius-round) bg-palette-white shadow-[0px_1px_2px_rgba(0,0,0,0.25)] transition checked:translate-x-[14px] checked:bg-accent-foreground"
      thumbStyle={timing}
      onChange={(e) => props.onChange?.(e.checked)}
    >
      {props.children}
    </BaseSwitch>
  );
}
