// The chat history's flick-to-dismiss gesture on NSH's list events: the source's use-scroll-keyboard-dismiss.ts, which
// strategy-native.tsx uses on iOS and Android. The classifier is model.ts; this file reads the list's events, the
// keyboard and the clock, and the timeline wires it on native only. NSH has no hooks, so the source's hook is a factory
// that the timeline calls once per list.
//
// Timing. NSH's list events carry no timestamp: ScrollEvent is offset, contentSize, size and zoomScale, and the drag
// events carry the offset alone. So each event is stamped with performance.now() when NSH delivers it. NSH's docs say
// onScroll arrives at most once per display frame; the headless probe saw one every 16.7 ms at 60 Hz, plus one extra
// on a drag's first frame with the same stamp (the model ignores samples under 30 ms apart). So a stamp lags its
// sample by up to one frame plus any JS queueing. If nothing queues, a span's length is off by at most one frame: for a
// 100 ms flick, about 17% at 60 Hz and 8% at 120 Hz. None of this is measured on a device. The model's 30 ms sample
// floor is about two frames, so the shortest sampled spans are the least exact. Native timestamps would remove the lag;
// NSH's list events expose none (its touch events do carry one).
//
// Keyboard. Keyboard.dismiss() unfocuses the focused input and hides the keyboard (nsh's KeyboardModule). NSH has no
// accessor for the focused input, so production runs the dismissal alone; `blur` is a separate step, which the tests
// fill in to pin the sequence.
//
// Two dismissals. From Android 11 a drag that reaches the keyboard takes it along (the list's "interactive"), and NSH
// decides where it goes as the finger lifts: it starts the keyboard's animation, then reports the drag's end, and the
// keyboard's new height (0 when it leaves) comes a frame or so later. A Keyboard.dismiss() in between would ask the
// system to hide a keyboard the drag is still moving. So there the flick looks at the keyboard again a moment later.
import { context, Keyboard, platform, type Point } from "nsh";
import { keyboardShift } from "../../../../app/platform/keyboard-shift";
import {
  beginDrag,
  IDLE_SCROLL_KEYBOARD_DISMISS_GESTURE,
  recordScroll,
  releaseDrag,
  type ScrollKeyboardDismissEvent,
  type ScrollKeyboardDismissGesture,
} from "./model";

/** What the gesture reads and does: the clock, the keyboard's overlap (0 while hidden), the blur and the dismissal. */
export interface ScrollKeyboardDismissEnv {
  now(): number;
  shift(): number;
  /** Blur of the focused input, before the dismissal. Unset in production (see above). */
  blur?(): void;
  dismiss(): void;
  /** Runs `run` after `ms`. */
  later(run: () => void, ms: number): void;
}

export const SCROLL_KEYBOARD_DISMISS_ENV: ScrollKeyboardDismissEnv = {
  now: () => performance.now(),
  shift: () => keyboardShift(),
  dismiss: () => Keyboard.dismiss(),
  later: (run, ms) => setTimeout(run, ms),
};

/** The environment the timeline's list reads. A provider swaps it (the dev entry's fake keyboard and clock). */
export const ScrollKeyboardDismissContext = context<ScrollKeyboardDismissEnv>(SCROLL_KEYBOARD_DISMISS_ENV);

type Device = Pick<typeof platform, "os" | "version">;

/** The API level (Android 11) from which NSH's "interactive" follows the finger; before it, it runs as "on-drag". */
const ANDROID_INTERACTIVE_API = 30;
/** Room for NSH's report of a keyboard the drag sent away, a flick the system had not yet handed it to included. */
const ANDROID_DRAG_SETTLE_MS = 100;

/**
 * The list's keyboardDismissMode. "interactive" (iOS, Android 11+) moves the keyboard with a finger that drags into it,
 * down and up again; a drag that stays above it leaves it. Older Android stays "none" on purpose: "on-drag", which
 * "interactive" falls back to there, would close the keyboard on the first pixel of any peek-scroll while composing
 * (#2417). So the flick below is its only drag that closes it.
 */
export function scrollKeyboardDismissMode(device: Device = platform): "interactive" | "none" {
  if (device.os === "ios") return "interactive";
  return device.os === "android" && Number(device.version) >= ANDROID_INTERACTIVE_API ? "interactive" : "none";
}

/** The list events the gesture needs; the timeline forwards each one. */
export interface ScrollKeyboardDismissHandlers {
  onScrollDragStart(event: { offset: Point }): void;
  onScroll(event: { offset: Point }): void;
  onScrollDragEnd(event: { offset: Point }): void;
}

/** Creates the keyboard-dismiss handlers for one list: the gesture lives in this closure, so each list has its own. */
export function createScrollKeyboardDismiss(
  env: ScrollKeyboardDismissEnv = SCROLL_KEYBOARD_DISMISS_ENV,
  device: Device = platform,
): ScrollKeyboardDismissHandlers {
  let gesture: ScrollKeyboardDismissGesture = IDLE_SCROLL_KEYBOARD_DISMISS_GESTURE;
  const dragTakesKeyboard = device.os === "android" && scrollKeyboardDismissMode(device) === "interactive";
  // `shift` is the keyboard's overlap: 0 with no software keyboard (a hardware keyboard's focused composer), where
  // nothing is dismissed, and 0 once a drag has sent it away.
  const close = () => {
    if (env.shift() <= 0) return;
    env.blur?.();
    env.dismiss();
  };
  const sample = (event: { offset: Point }): ScrollKeyboardDismissEvent => ({
    timeStamp: env.now(),
    nativeEvent: { contentOffset: { y: event.offset.y } },
  });
  return {
    onScrollDragStart(event) {
      gesture = beginDrag(sample(event));
    },
    onScroll(event) {
      gesture = recordScroll(gesture, sample(event));
    },
    onScrollDragEnd(event) {
      const release = releaseDrag(gesture, sample(event));
      gesture = release.gesture;
      // A keyboard that was down at the release is left alone, also when one comes up before the second look.
      if (!release.shouldDismiss || env.shift() <= 0) return;
      if (dragTakesKeyboard) env.later(close, ANDROID_DRAG_SETTLE_MS);
      else close();
    },
  };
}
