// An Attention row: accent dot, title, the message under it (muted, two lines at most), then the subagent's title or "Permission"
// as the last and smallest line, the age, and the Answer button and the dismiss ✓ (hover/focus on desktop, always on touch;
// needs_user items only, and not for a viewer).
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §9.2
import { View, type JSX } from "nsh";
import { describeCompactTimeAgo, nowMinute } from "../../core";
import { Icon, Pressable, TooltipContent, TOOLTIP_DELAY, cx } from "../../ui";
import { WorkText } from "./text";
import { isDismissible, type Need } from "./needs";
import { answerHitSlop, dismissHitSlop } from "./press";

const TABULAR = { fontVariant: ["tabular-nums" as const] };

/** The hover plate over the row's right end: 24 pt of fade (20% of 120) then solid behind Answer and ✓. */
const PLATE_WIDTH = 120;
const PLATE_FADE = 24;
/** Same masked-fill technique as the sidebar's TrailingScrim (sidebar/components/marks.tsx). */
const PLATE_MASK = "linear-gradient(to right, transparent 0%, black 20%, black 100%)";

export function NeedRow(props: {
  need: Need;
  touch: boolean;
  /** The user may resolve and answer (`session.write`): without it the row has neither control. */
  respond: boolean;
  /** The card surface behind the row, so the hover plate matches the hovered row's fill. */
  surface?: "surface0" | "surface1";
  onJump: () => void;
  onDismiss: () => void;
  onAnswer: () => void;
}): JSX.Element {
  const need = () => props.need;
  const touch = () => props.touch;
  /** The second line: a subagent's title, or the fact that this one asks for permission. */
  const sub = () => {
    if (need().source) return need().source;
    if (need().kind === "permission") return "Permission";
    return undefined;
  };
  const detail = () => need().detail;
  /** More than the title line: the row grows with it and keeps its minimum height as the press area. */
  const tall = () => sub() !== undefined || detail() !== undefined;
  const age = () => describeCompactTimeAgo(need().since, nowMinute()).label;
  const dismissible = () => isDismissible(need()) && props.respond;
  const rowClass = () =>
    cx(
      "group relative flex-row items-center gap-[8px] rounded-(--radius-legacy-7) px-[8px] hover:bg-interaction-highlight active:bg-interaction-highlight",
      touch() ? cx("min-h-[44px]", tall() && "py-[6px]") : cx("min-h-[28px]", tall() ? "min-h-[40px] py-[4px]" : "min-h-[28px]"),
    );
  const dismiss = () => props.onDismiss();
  const answer = () => props.onAnswer();
  const tooltip = () => (
    <TooltipContent delay={TOOLTIP_DELAY.row} maxWidth={320}>
      <View class="flex-col gap-[2px]" testID={`work-need-tip-${need().needID ?? need().key}`}>
        <WorkText size="sm" color="foreground">
          {need().title}
        </WorkText>
        <If when={need().detail}>
          {(detail) => (
            <WorkText size="xs" color="foreground-muted" numberOfLines={4}>
              {detail()}
            </WorkText>
          )}
        </If>
      </View>
    </TooltipContent>
  );
  return (
    <Pressable
      class={rowClass()}
      focusRing="inside"
      accessibilityLabel={need().title}
      testID={`work-need-${need().key}`}
      tooltip={touch() ? undefined : tooltip()}
      onPress={() => props.onJump()}
    >
      <View class="w-[14px] shrink-0 items-center justify-center">
        <View class="size-[6px] rounded-(--radius-round) bg-accent" />
      </View>
      <View class="min-w-0 flex-1 flex-col">
        <WorkText
          size={touch() ? "base" : "sm"}
          color="foreground-unselected"
          numberOfLines={1}
          testID={`work-need-title-${need().key}`}
        >
          {need().title}
        </WorkText>
        <If when={detail()}>
          {(text) => (
            <WorkText size={touch() ? "sm" : "xs"} color="foreground-muted" numberOfLines={2} testID={`work-need-detail-${need().key}`}>
              {text()}
            </WorkText>
          )}
        </If>
        <If when={sub()}>
          {(line) => (
            <WorkText size="xs" color="foreground-muted" numberOfLines={1} testID={`work-need-sub-${need().key}`}>
              {line()}
            </WorkText>
          )}
        </If>
      </View>
      <If when={!touch() && dismissible()}>
        <View
          class="pointer-events-none absolute top-0 right-0 bottom-0 hidden group-hover:flex group-focus-within:flex"
          style={{ width: PLATE_WIDTH }}
          testID={`work-need-plate-${need().needID}`}
        >
          <View
            class={cx("absolute inset-0 rounded-r-(--radius-control)", props.surface === "surface1" ? "bg-surface1" : "bg-surface0")}
            style={{ maskImage: PLATE_MASK }}
          />
          <View
            class="absolute inset-0 rounded-r-(--radius-control) bg-interaction-highlight"
            style={{ maskImage: PLATE_MASK }}
          />
        </View>
      </If>
      <If
        when={touch()}
        else={
          <View class={cx("relative shrink-0 flex-row items-center justify-end", dismissible() ? "h-[22px] min-w-[22px]" : "")}>
            <WorkText
              size="xs"
              color="foreground-muted"
              numberOfLines={1}
              style={TABULAR}
              class={cx(dismissible() && "group-hover:opacity-0 group-focus-within:opacity-0")}
              testID={`work-need-age-${need().key}`}
            >
              {age()}
            </WorkText>
            <If when={dismissible()}>
              <View class="absolute top-0 right-0 bottom-0 hidden flex-row items-center justify-end gap-[4px] group-hover:flex group-focus-within:flex">
                <Pressable
                  class="h-[22px] items-center justify-center rounded-(--radius-small) bg-surface3 px-[8px] hover:bg-surface4"
                  focusRing="inside"
                  hitSlop={answerHitSlop("pointer")}
                  accessibilityLabel={`Answer ${need().title}`}
                  testID={`work-need-answer-${need().needID}`}
                  onPress={answer}
                >
                  <WorkText size="xs" color="foreground">
                    Answer
                  </WorkText>
                </Pressable>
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
          <View class="shrink-0 flex-row items-center gap-[6px]">
            <Pressable
              class="h-[30px] items-center justify-center rounded-(--radius-control) bg-surface3 px-[10px] active:bg-surface4"
              focusRing="inside"
              hitSlop={answerHitSlop("touch")}
              accessibilityLabel={`Answer ${need().title}`}
              testID={`work-need-answer-${need().needID}`}
              onPress={answer}
            >
              <WorkText size="sm" color="foreground">
                Answer
              </WorkText>
            </Pressable>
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
          </View>
        </If>
        <If when={!dismissible()}>
          <WorkText size="meta" color="foreground-muted" numberOfLines={1} style={TABULAR}>
            {age()}
          </WorkText>
        </If>
      </If>
    </Pressable>
  );
}
