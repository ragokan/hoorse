// The palette disc shared by Settings' host colour picker and the project colour grid: a filled identity circle with
// the selected swatch ringed and checked. Pass `onPress` for a picker (hover rings it at 40% foreground and its
// label tooltips); omit it for a passive swatch.
import { View } from "nsh";
import { Icon } from "../icons/Icon";
import { sizedValue } from "../mobile/sizing";
import type { IdentityColorName } from "../tokens";
import { Pressable } from "./pressable";
import { cx } from "./shared";
import { TOOLTIP_DELAY, TooltipContent } from "./tooltip";

export function ColorSwatch(props: {
  color: IdentityColorName | null;
  /** Points; 16 in menus, 28 or 44 in the project grid. */
  size?: number;
  selected?: boolean;
  onPress?: () => void;
  label?: string;
  testID?: string;
  disabled?: boolean;
}) {
  const size = () => props.size ?? 16;
  const body = (
    <View
      testID={props.testID ? `${props.testID}-disc` : undefined}
      class={cx(
        "items-center justify-center rounded-(--radius-round) border",
        props.color ? `bg-identity-fg-${props.color}` : "border-border",
        props.selected && "border-2 border-foreground",
        // A picker's swatch rings at 40% foreground under the pointer (the selected one's ring is full strength).
        props.onPress && !props.selected && "group-hover:border-foreground/40",
      )}
      style={{ width: size(), height: size() }}
    >
      <If when={props.selected}>
        <Icon name="check" size={sizedValue({ touch: 22, pointer: 15 })} color="surface-sidebar" />
      </If>
    </View>
  );
  return props.onPress ? (
    <Pressable
      role="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected === true }}
      testID={props.testID}
      disabled={props.disabled}
      class="group"
      tooltip={props.label ? <TooltipContent label={props.label} delay={TOOLTIP_DELAY.row} /> : undefined}
      onPress={props.onPress}
    >
      {body}
    </Pressable>
  ) : (
    body
  );
}
