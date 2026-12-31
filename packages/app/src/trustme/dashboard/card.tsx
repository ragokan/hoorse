// A line of muted text (an empty state, a hint), and the press area the compact buttons grow to on touch.
import type { JSX } from "nsh";
import { UiText } from "../../ui";

/** A compact button's press area on touch: 30 or 32 pt tall, grown to the 44 pt target the phone rule asks for. */
export const PRESS_SLOP = { top: 7, bottom: 7 } as const;

export function Quiet(props: { testID?: string; children?: JSX.Element }) {
  return (
    <UiText size="base" color="foreground-muted" testID={props.testID}>
      {props.children}
    </UiText>
  );
}
