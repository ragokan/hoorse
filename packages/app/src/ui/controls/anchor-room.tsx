// The room a list above an anchor may take: the anchor's top measured at rest, less the keyboard's lift of it,
// the top safe inset and 12 pt on either side.
//
// The list stays a child of the anchor (`bottom-full`), so it follows the anchor's live size and the keyboard's
// translate by layout, and only its height comes from the measurement. NSH's `measure()` leaves transforms out,
// so a translated anchor (the Android composer's `KeyboardFillView`) measures where it rests; an anchor
// lifted by layout (the iOS composer's offset) measures where the keyboard put it, which is where it rests then.
import { cleanup, computed, effect, type JSX, keyboardFrame, linkedSignal, safeArea, signal, untracked, View, type ViewRef, windowSize } from "nsh";
import { keyboardAnchor, reserveKeyboardLayoutShift } from "../../app/platform/keyboard-shift";

/** Gap kept between an overlay and its anchor (`SPACING[3]`). */
const OFFSET_FROM_ANCHOR = 12;

/** The room above an anchor whose top is `anchorTop` in the root view. */
export function roomAboveAnchor(input: { anchorTop: number; reservedLift: number; topInset: number }): number {
  return Math.max(0, input.anchorTop - input.reservedLift - input.topInset - OFFSET_FROM_ANCHOR * 2);
}

export interface AnchorRoom {
  /** Goes inside the anchor (a positioned view): it fills it, unseen, and takes no touches. */
  Probe: () => JSX.Element;
  /** The list's height limit while `active`; null before the anchor is measured. */
  maxHeight: () => number | null;
}

/**
 * The room above an anchor (`AutocompletePopover`'s frame). While `active` the anchor is measured, and again as it
 * resizes, as the window resizes, as the keyboard starts moving and once it stops; the keyboard's lift of the anchor
 * (`keyboardAnchor().reservedLift`) is reserved at both ends while it moves (`reserveKeyboardLayoutShift`), so a
 * list never grows into the space a closing keyboard leaves before the anchor gets there: bounded at the keyboard's
 * ends, never per frame. Call in a component's body, inside the anchor's `KeyboardTranslateView` if it has one.
 */
export function anchorRoom(active: () => boolean): AnchorRoom {
  const { reservedLift } = keyboardAnchor();
  // Whether the room is wanted, as a value: a change of what `active` reads that leaves it true restarts nothing.
  const wanted = computed(() => active());
  // The anchor's top: null until measured, and again each time the room stops or starts being wanted.
  const anchorTop = linkedSignal<number | null>(() => {
    wanted();
    return null;
  });
  const lift = signal(untracked(reservedLift));
  let anchor: ViewRef | undefined;
  let generation = 0;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const remeasure = () => {
    const current = ++generation;
    if (!anchor || !untracked(active)) return;
    void anchor.measure().then((measured) => {
      if (current === generation && measured) anchorTop.set(measured.pagePosition.y);
    });
  };
  // A measurement still on its way when the room stops being wanted is dropped.
  effect(() => {
    if (!wanted()) generation++;
  });
  effect(() => {
    const target = reservedLift();
    const { duration } = keyboardFrame();
    void windowSize();
    untracked(() => {
      clearTimeout(settle);
      lift.set(reserveKeyboardLayoutShift({ current: lift(), target, phase: "start" }));
      remeasure();
      settle = setTimeout(() => {
        lift.set(reserveKeyboardLayoutShift({ current: lift(), target, phase: "end" }));
        remeasure();
      }, duration);
    });
  });
  cleanup(() => clearTimeout(settle));
  return {
    Probe: () => (
      <View
        class="absolute inset-0"
        style={{ pointerEvents: "none" }}
        focusable={false}
        accessibilityElementsHidden
        ref={(node) => {
          anchor = node;
        }}
        onLayout={remeasure}
      />
    ),
    maxHeight: () => {
      const top = anchorTop();
      return top === null ? null : roomAboveAnchor({ anchorTop: top, reservedLift: lift(), topInset: safeArea().top });
    },
  };
}
