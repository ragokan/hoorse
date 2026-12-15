// The composer's filled toolbar discs: Send (composer/input/input.tsx `sendButton`, `sendButtonDisc`,
// `SendButtonContent`) and Stop (composer/index.tsx `ComposerCancelButton`), at either sizing: Send a 28 / 32 pt disc
// (`TOOLBAR_DISC_SIZES`, glyph 16), Stop a 30 pt rounded square / 32 pt disc (`TOOLBAR_STOP_SIZES`, glyph 14 / 15).
// Touch-sized it also takes Send's press contact (composer/input/send-contact.ts).
import { Button as BaseButton } from "nsh/base";
import { cleanup, View } from "nsh";
import { Icon, type IconName } from "../icons/Icon";
import { type SizingValue, TOOLBAR_DISC_GLYPH_SIZES, TOOLBAR_DISC_SIZES, TOOLBAR_STOP_GLYPH_SIZES, TOOLBAR_STOP_SIZES } from "../mobile/sizing";
import { pressCursor } from "./cursor";
import { floorSlop } from "./hit-slop";
import { cx, FOCUS_RING } from "./shared";
import { Spinner } from "./spinner";
import { TooltipContent } from "./tooltip";

/**
 * `accent` (Send, Create): the accent disc with an `accent-foreground` glyph. `stop`: the theme's red, the app's only red
 * fill (Ink & Signal), with a square in the side surface's dark.
 */
export type DiscTone = "accent" | "stop";

const DISC: Record<DiscTone, string> = {
  accent: "bg-accent",
  stop: "bg-status-dot-danger",
};
// The pointer boxes. Stop is 2 pt taller than the 28 pt toolbar row, so its outer box takes -my-px: the row stays 28.
const DISC_BOX: Record<DiscTone, string> = {
  accent: "h-7 min-w-7 items-center justify-center rounded-full",
  stop: "h-[30px] min-w-[30px] items-center justify-center rounded-[10px]",
};
const SIZES: Record<DiscTone, SizingValue> = { accent: TOOLBAR_DISC_SIZES, stop: TOOLBAR_STOP_SIZES };
const GLYPH_SIZES: Record<DiscTone, SizingValue> = { accent: TOOLBAR_DISC_GLYPH_SIZES, stop: TOOLBAR_STOP_GLYPH_SIZES };

export interface DiscButtonProps {
  /** What screen readers say. */
  accessibilityLabel: string;
  /** What pressing it does, for screen readers (Send's alternate action on a long press). */
  accessibilityHint?: string;
  /** `accent` (default) or `stop`. */
  tone?: DiscTone;
  /**
   * `pointer` (default): 28 pt (Stop 30), a 16 pt glyph, a tooltip. `touch`: 32 pt (Stop 32; `TOOLBAR_DISC_SIZES.touch`),
   * a 16 / 15 pt glyph, presses up to a 44 pt target on every side, no tooltip; it takes `onLongPress` and the press
   * contact (`onContact`, `held`).
   */
  sizing?: "pointer" | "touch";
  /** The glyph (default `arrow-up`; Create's `corner-down-left`). A `stop` disc draws its square. */
  icon?: IconName;
  /** A 14 pt spinner in place of the glyph (sending, canceling); also tells screen readers it is busy. */
  loading?: boolean;
  /** No presses, half opacity (`buttonDisabled`). Touch-sized, a contact still `held` keeps its touches. */
  disabled?: boolean;
  /** Tooltip label, above it 8 pt away (shown at once), with `shortcut` keys or a `chord`. Pointer only. */
  tooltip?: string;
  shortcut?: string[];
  chord?: string[][];
  class?: string;
  testID?: string;
  onPress?: () => void;
  /** Touch: a long press (Send's alternate action). A contact presses once: NSH presses nothing on the release after it. */
  onLongPress?: () => void;
  /**
   * Touch: a finger went down on it (`true`) or the contact ended (`false`): released, cancelled, or the button went away
   * with the finger still down. send-contact.ts `useSendContact`: while it is down the caller keeps Send in place.
   */
  onContact?: (down: boolean) => void;
  /** Touch: the caller still holds a contact (`onContact`), so a disabled disc keeps taking it (`useSendGesture`'s `!held && disabled`). */
  held?: boolean;
}

/** The glyph, word or spinner inside the disc; Stop's square is lucide's `Square` filled dark, at its glyph size. */
function DiscContent(props: { tone: DiscTone; icon?: IconName; loading?: boolean; glyph: number }) {
  const glyphColor = () => (props.tone === "stop" ? "surface-sidebar" : "accent-foreground");
  return (
    <If
      when={props.loading}
      else={
        <If
          when={props.tone === "stop"}
          else={
            <Icon name={props.icon ?? "arrow-up"} size={props.glyph} color={glyphColor()} />
          }
        >
          <Icon name="square" filled size={props.glyph} color="surface-sidebar" />
        </If>
      }
    >
      <Spinner size={14} color={glyphColor()} />
    </If>
  );
}

/**
 * A round filled button: the composer's Send and Stop. 0.7 opacity while pressed (`discPressed`), 0.5 disabled. The
 * caller spaces it (`sendButton` `marginLeft`: 4 pt pointer, 6 pt touch). Pointer-sized it has the app's keyboard ring.
 */
export function DiscButton(props: DiscButtonProps) {
  const tone = () => props.tone ?? "accent";
  return (
    <If when={props.sizing === "touch"} else={
      <BaseButton
        class={cx(DISC_BOX[tone()], tone() === "stop" && "-my-px", "p-0 active:opacity-70 disabled:opacity-50", pressCursor(props.disabled, { hand: true }), FOCUS_RING, props.class)}
        disabled={props.disabled}
        busy={props.loading}
        accessibilityLabel={props.accessibilityLabel}
        accessibilityHint={props.accessibilityHint}
        tooltip={
          props.tooltip ? (
            <TooltipContent label={props.tooltip} keys={props.shortcut} chord={props.chord} placement="top" offset={8} />
          ) : undefined
        }
        testID={props.testID}
        onPress={props.onPress}
      >
        <View class={cx(DISC_BOX[tone()], DISC[tone()])} testID={props.testID ? `${props.testID}-disc` : undefined}>
          <DiscContent tone={tone()} icon={props.icon} loading={props.loading} glyph={GLYPH_SIZES[tone()].pointer} />
        </View>
      </BaseButton>
    }>
      <TouchDisc {...props} tone={tone()} />
    </If>
  );
}

/**
 * Touch-sized: a plain view, which hears long presses and the touch's end (`nsh/base`'s Button has neither). One
 * contact presses once (send-contact.ts `useSendGesture`): NSH's long press is never followed by a press
 * (touch-and-gestures.md), so a long press's release sends nothing more.
 */
function TouchDisc(props: DiscButtonProps & { tone: DiscTone }) {
  const size = SIZES[props.tone].touch;
  const slop = floorSlop(size, "touch");
  // The view going away with the finger down never hears its end (send-contact.ts `targetGone`).
  cleanup(() => {
    if (props.held) props.onContact?.(false);
  });
  return (
    <View
      role="button"
      class={cx("shrink-0 items-center justify-center rounded-full active:opacity-70", props.disabled && "opacity-50", props.class)}
      style={{ minWidth: size, height: size }}
      hitSlop={{ top: slop, bottom: slop, left: slop, right: slop }}
      disabled={!!props.disabled && !props.held}
      accessibilityState={{ disabled: !!props.disabled, busy: !!props.loading }}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityHint={props.accessibilityHint}
      testID={props.testID}
      onPressDown={() => props.onContact?.(true)}
      onPressUp={() => props.onContact?.(false)}
      onTouchCancel={() => props.onContact?.(false)}
      // A held disc takes presses while disabled, to hear its contact end; it runs none of them.
      onPress={() => {
        if (!props.disabled) props.onPress?.();
      }}
      onLongPress={props.onLongPress ? () => {
        if (!props.disabled) props.onLongPress?.();
      } : undefined}
    >
      <View
        class={cx("items-center justify-center rounded-full", DISC[props.tone])}
        style={{ minWidth: size, height: size, pointerEvents: "none" }}
        testID={props.testID ? `${props.testID}-disc` : undefined}
      >
        <DiscContent tone={props.tone} icon={props.icon} loading={props.loading} glyph={GLYPH_SIZES[props.tone].touch} />
      </View>
    </View>
  );
}
