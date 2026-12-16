// A Needs you row: accent dot, title, optional second line (the subagent's title, or "Permission"),
// the age, and the dismiss ✓ (hover/focus on desktop, always on touch; needs_user items only).
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §9.2
import { View, type JSX } from "nsh";
import { describeCompactTimeAgo, nowMinute } from "../../core";
import { Icon, Pressable, UiText, cx } from "../../ui";
import { isDismissible, type Need } from "./needs";
import { dismissHitSlop } from "./press";

const TABULAR = { fontVariant: ["tabular-nums" as const] };

export function NeedRow(props: { need: Need; touch: boolean; onJump: () => void; onDismiss: () => void }): JSX.Element {
  const need = () => props.need;
  const touch = () => props.touch;
  /** The second line: a descendant's title, or the fact that this one asks for permission. */
  const sub = () => {
    if (need().source) return need().source;
    if (need().kind === "permission") return "Permission";
    return undefined;
  };
  const twoLine = () => sub() !== undefined;
  const age = () => describeCompactTimeAgo(need().since, nowMinute()).label;
  const dismissible = () => isDismissible(need());
  const rowClass = () =>
    cx(
      "group flex-row items-center gap-[8px] rounded-(--radius-legacy-7) px-[8px] hover:bg-interaction-highlight active:bg-interaction-highlight",
      touch()
        ? cx("min-h-[44px]", twoLine() && "py-[4px]")
        : cx("min-h-[28px]", twoLine() ? "min-h-[40px] py-[3px]" : "min-h-[28px]"),
    );
  const dismiss = () => props.onDismiss();
  return (
    <Pressable
      class={rowClass()}
      focusRing="inside"
      accessibilityLabel={need().title}
      testID={`work-need-${need().key}`}
      onPress={() => props.onJump()}
    >
      <View class="w-[14px] shrink-0 items-center justify-center">
        <View class="size-[6px] rounded-(--radius-round) bg-accent" />
      </View>
      <View class="min-w-0 flex-1 flex-col">
        <UiText
          size={touch() ? "base" : "sm"}
          color="foreground-unselected"
          numberOfLines={1}
          testID={`work-need-title-${need().key}`}
        >
          {need().title}
        </UiText>
        <If when={sub()}>
          {(line) => (
            <UiText size="xs" color="foreground-muted" numberOfLines={1} testID={`work-need-sub-${need().key}`}>
              {line()}
            </UiText>
          )}
        </If>
      </View>
      <If
        when={touch()}
        else={
          <View class={cx("relative shrink-0 flex-row items-center justify-end", dismissible() ? "h-[22px] min-w-[22px]" : "")}>
            <UiText
              size="xs"
              color="foreground-muted"
              numberOfLines={1}
              style={TABULAR}
              class={cx(dismissible() && "group-hover:opacity-0 group-focus-within:opacity-0")}
              testID={`work-need-age-${need().key}`}
            >
              {age()}
            </UiText>
            <If when={dismissible()}>
              <View class="absolute inset-0 hidden flex-row items-center justify-end group-hover:flex group-focus-within:flex">
                <Pressable
                  class="size-[22px] items-center justify-center rounded-(--radius-small) bg-surface3 hover:bg-surface4"
                  focusRing="inside"
                  hitSlop={dismissHitSlop("pointer")}
                  accessibilityLabel={`Dismiss ${need().title}`}
                  testID={`work-need-dismiss-${need().needID}`}
                  onPress={dismiss}
                >
                  <Icon name="check" size={12} color="foreground" />
                </Pressable>
              </View>
            </If>
          </View>
        }
      >
        <If when={dismissible()}>
          <Pressable
            class="size-[30px] shrink-0 items-center justify-center rounded-(--radius-control) bg-surface3 active:bg-surface4"
            focusRing="inside"
            hitSlop={dismissHitSlop("touch")}
            accessibilityLabel={`Dismiss ${need().title}`}
            testID={`work-need-dismiss-${need().needID}`}
            onPress={dismiss}
          >
            <Icon name="check" size={14} color="foreground" />
          </Pressable>
        </If>
        <If when={!dismissible()}>
          <UiText size="meta" color="foreground-muted" numberOfLines={1} style={TABULAR}>
            {age()}
          </UiText>
        </If>
      </If>
    </Pressable>
  );
}
