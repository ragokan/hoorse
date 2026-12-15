// The "Sessions" header above the list (the mockup's `.sec`): quiet chrome, an `xs` semibold uppercase label 4 pt over
// the first group (item 17: the display preferences menu and its grouping, sort, filter and row settings are gone). On the
// Mac 14 over it: the list's 4 and the label's 12 (`.sb-list`, `.sec`), less the 2 its 1.4 line adds to the web's.
import { View } from "nsh";
import { cx, sizingClass, textRole, UiText } from "../../../ui";

export function SessionsSectionHeader() {
  return (
    <View class={cx("pb-1 pt-[7px] md:pt-3.5", sizingClass("px", { touch: 12, pointer: 10 }))} testID="sidebar-sessions-header">
      <UiText {...textRole("section")} color="foreground-muted" class="uppercase">
        Sessions
      </UiText>
    </View>
  );
}
