// The compact layout's Work pill: the Work icon, "Work" and, while something needs you, the header Work button's count. Shown
// first in the pill row while the root session has a Work card or tasks; a press opens the Work sheet, as the Agent actions
// menu's Work item does. A subagent and a session with an empty card and no tasks have none, and wide layouts keep the column,
// popover and header Work button.
import { type JSX, View } from "nsh";
import { cx, Icon, UiText } from "../../../ui";
import { chipLabelSize, PILL_CLASS, PILL_HIT_SLOP, PILL_HOVER_CLASS, pillGlyphSize } from "./bar";

export interface WorkPillProps {
  /** The root session has a Work card or tasks, in the compact layout. */
  shown: () => boolean;
  /** Open needs of the session that block the agent. */
  count: () => number;
  onPress: () => void;
}

export function WorkPill(props: WorkPillProps): JSX.Element {
  return (
    <View
      role="button"
      class={cx(PILL_CLASS, PILL_HOVER_CLASS, "gap-1.5 focus-visible:outline-2 focus-visible:outline-accent-bright")}
      accessibilityLabel={props.count() ? `Work, ${props.count()} need you` : "Work"}
      hitSlop={{ top: PILL_HIT_SLOP(), bottom: PILL_HIT_SLOP() }}
      testID="composer-work-pill"
      onPress={props.onPress}
    >
      <Icon name="work" size={pillGlyphSize()} color="foreground-muted" testID="composer-work-pill-icon" />
      <UiText size={chipLabelSize()} color="foreground-secondary" numberOfLines={1}>
        Work
      </UiText>
      <If when={props.count()}>
        {(count) => (
          <UiText
            size={chipLabelSize()}
            weight="bold"
            color="status-pill-neutral"
            numberOfLines={1}
            style={{ fontVariant: ["tabular-nums" as const] }}
            testID="composer-work-pill-count"
          >
            {String(count())}
          </UiText>
        )}
      </If>
    </View>
  );
}
