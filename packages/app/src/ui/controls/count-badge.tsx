// The accent count badge on a header button's glyph: the session header's Work button.
import { type JSX, View } from "nsh";
import { UiText } from "../text";

/**
 * A 14 pt accent circle with 12 pt semibold tabular `accent-foreground` text (12 is the font floor) inside a 1.5 pt
 * `surface0` ring: 17 pt overall. It sits on the top-right corner of its parent, the parent's `relative` frame: its
 * centre near the corner, so it covers the 16 pt glyph (6 pt in from each side of a 28 pt button) by about 2 pt.
 * `testID` names the circle; the ring is `<testID>-ring` and the number `<testID>-count`.
 */
export function CountBadge(props: { count: () => number; testID: string }): JSX.Element {
  return (
    <View
      class="pointer-events-none absolute -right-2 -top-2 items-center justify-center rounded-(--radius-round) bg-surface0 p-[1.5px]"
      testID={`${props.testID}-ring`}
    >
      <View class="h-[14px] min-w-[14px] items-center justify-center rounded-(--radius-round) bg-accent px-[3px]" testID={props.testID}>
        <UiText
          control
          size="xs"
          leading="tight-xs"
          weight="semibold"
          color="accent-foreground"
          numberOfLines={1}
          style={{ fontVariant: ["tabular-nums" as const] }}
          testID={`${props.testID}-count`}
        >
          {String(props.count())}
        </UiText>
      </View>
    </View>
  );
}
