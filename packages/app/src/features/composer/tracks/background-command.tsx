// The first pill moves blocking shells aside.
import { View } from "nsh";
import { isCompact, shortcutOf } from "../../../app";
import { cx, Kbd, Spinner, UiText } from "../../../ui";
import { chipLabelSize, PILL_CLASS, PILL_HIT_SLOP, PILL_HOVER_CLASS } from "./bar";

export function BackgroundCommandPill(props: { count: number; pending: boolean; disabled: boolean; onPress: () => void }) {
  const label = () => props.count > 1 ? "Move all to background" : "Move to background";
  // Compact layouts omit the keyboard hint; touch devices detect no hardware keyboard and hide it anyway.
  const keys = () => (isCompact() ? undefined : shortcutOf("session.background")[0]?.split("+"));
  return (
    <View
      role="button"
      testID="move-to-background"
      accessibilityLabel={label()}
      accessibilityHint="Moves blocking work in this session to the background and lets the turn continue"
      accessibilityState={{ disabled: props.disabled, busy: props.pending }}
      hitSlop={{ top: PILL_HIT_SLOP(), bottom: PILL_HIT_SLOP() }}
      class={cx(PILL_CLASS, PILL_HOVER_CLASS, "group shrink-0 gap-2 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent-bright")}
      disabled={props.disabled}
      onPress={props.onPress}
    >
      <View class="relative items-center justify-center">
        <UiText size={chipLabelSize()} numberOfLines={1} class={cx("text-foreground-secondary group-hover:text-foreground", props.pending && "opacity-0")}>{label()}</UiText>
        <If when={props.pending}>
          <View class="absolute inset-0 items-center justify-center"><Spinner size={14} color="foreground-muted" /></View>
        </If>
      </View>
      <Kbd keys={keys()} />
    </View>
  );
}
