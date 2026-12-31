// The compact layout's Work pill: the Work icon and "Work", no count. Shown first in the pill row
// while the root session has a Work card or tasks (the Work tab exists); a press opens the side-panel sheet on
// the Work tab, the Agent actions menu's Work item. A subagent and a session with an empty card and no tasks have
// none, and wide layouts keep the column, popover and header Work button.
import { type JSX, View } from "nsh";
import { cx, Icon, UiText } from "../../../ui";
import { chipLabelSize, PILL_CLASS, PILL_HIT_SLOP, PILL_HOVER_CLASS, pillGlyphSize } from "./bar";

export function WorkPill(props: { onPress: () => void }): JSX.Element {
  return (
    <View
      role="button"
      class={cx(PILL_CLASS, PILL_HOVER_CLASS, "gap-1.5 focus-visible:outline-2 focus-visible:outline-accent-bright")}
      accessibilityLabel="Work"
      hitSlop={{ top: PILL_HIT_SLOP(), bottom: PILL_HIT_SLOP() }}
      testID="composer-work-pill"
      onPress={props.onPress}
    >
      <Icon name="work" size={pillGlyphSize()} color="foreground-muted" testID="composer-work-pill-icon" />
      <UiText size={chipLabelSize()} color="foreground-secondary" numberOfLines={1}>
        Work
      </UiText>
    </View>
  );
}
