// Merged from several smaller test files: each former file keeps its tests under its own describe.
// Run: nsh test src/features/timeline/stream/scroll-keyboard-dismiss/scroll-keyboard-dismiss.test.tsx
import { describe, expect, test } from "nsh/test";
import { beginDrag, IDLE_SCROLL_KEYBOARD_DISMISS_GESTURE, recordScroll, releaseDrag, type ScrollKeyboardDismissEvent, type ScrollKeyboardDismissGesture } from "./model";
import { createScrollKeyboardDismiss, type ScrollKeyboardDismissEnv, type ScrollKeyboardDismissHandlers, scrollKeyboardDismissMode } from "./use-scroll-keyboard-dismiss";

describe("model.test", () => {
  interface Point {
    ts: number;
    y: number;
  }

  function event(point: Point): ScrollKeyboardDismissEvent {
    return {
      timeStamp: point.ts,
      nativeEvent: {
        contentOffset: { y: point.y },
      },
    };
  }

  function dragThrough(start: Point, points: Point[]): ScrollKeyboardDismissGesture {
    return points.reduce(
      (gesture, point) => recordScroll(gesture, event(point)),
      beginDrag(event(start)),
    );
  }

  function shouldDismiss(start: Point, points: Point[], release: Point): boolean {
    return releaseDrag(dragThrough(start, points), event(release)).shouldDismiss;
  }

  describe("scroll keyboard dismissal", () => {
    test("keeps the keyboard up for a slow read-scroll", () => {
      expect(
        shouldDismiss(
          { ts: 1000, y: 0 },
          [
            { ts: 1040, y: -8 },
            { ts: 1080, y: -16 },
            { ts: 1120, y: -24 },
          ],
          { ts: 1160, y: -32 },
        ),
      ).toBe(false);
    });

    test("splits dismissing from keeping at 1.5 points per millisecond", () => {
      // 100 ms span: 149 points is 1.49 points per millisecond, 150 is exactly the threshold (not
      // above it), 151 is 1.51. A threshold of 0.5 or 3 changes one of these.
      expect(shouldDismiss({ ts: 1000, y: 0 }, [], { ts: 1100, y: -149 })).toBe(false);
      expect(shouldDismiss({ ts: 1000, y: 0 }, [], { ts: 1100, y: -150 })).toBe(false);
      expect(shouldDismiss({ ts: 1000, y: 0 }, [], { ts: 1100, y: -151 })).toBe(true);
    });

    test("dismisses for a flick toward older messages", () => {
      expect(shouldDismiss({ ts: 1000, y: 0 }, [{ ts: 1040, y: -120 }], { ts: 1080, y: -240 })).toBe(
        true,
      );
    });

    test("keeps the keyboard up when the list moves toward newer messages", () => {
      expect(shouldDismiss({ ts: 1000, y: 0 }, [{ ts: 1040, y: 120 }], { ts: 1080, y: 240 })).toBe(
        false,
      );
    });

    test("keeps a fast-but-decelerating drag below the release threshold", () => {
      expect(
        shouldDismiss(
          { ts: 1000, y: 0 },
          [
            { ts: 1100, y: -500 },
            { ts: 1200, y: -590 },
            { ts: 1270, y: -598 },
          ],
          { ts: 1300, y: -600 },
        ),
      ).toBe(false);
    });

    test("uses the whole drag when the gesture is too short to sample", () => {
      expect(shouldDismiss({ ts: 1000, y: 0 }, [], { ts: 1020, y: -60 })).toBe(true);
    });

    test("steps back a sample when release lands immediately after one", () => {
      expect(
        shouldDismiss(
          { ts: 1000, y: 0 },
          [
            { ts: 1040, y: -120 },
            { ts: 1075, y: -225 },
          ],
          { ts: 1080, y: -240 },
        ),
      ).toBe(true);
    });

    test("keeps the keyboard up when release has no measurable time span", () => {
      expect(shouldDismiss({ ts: 1000, y: 0 }, [], { ts: 1000, y: -90 })).toBe(false);
    });

    test("ignores scroll events that arrive before the minimum sample span", () => {
      expect(
        shouldDismiss({ ts: 1000, y: 0 }, [{ ts: 1029, y: -1000 }], { ts: 1060, y: -1000 }),
      ).toBe(true);
    });

    test("ignores scroll and release events without a matching drag", () => {
      const idle = recordScroll(IDLE_SCROLL_KEYBOARD_DISMISS_GESTURE, event({ ts: 1000, y: -200 }));
      expect(idle).toBe(IDLE_SCROLL_KEYBOARD_DISMISS_GESTURE);
      expect(releaseDrag(idle, event({ ts: 1010, y: -300 })).shouldDismiss).toBe(false);
    });

    test("returns to idle after release", () => {
      const release = releaseDrag(beginDrag(event({ ts: 1000, y: 0 })), event({ ts: 1020, y: -60 }));
      expect(release.gesture).toBe(IDLE_SCROLL_KEYBOARD_DISMISS_GESTURE);
    });
  });
});

describe("use-scroll-keyboard-dismiss.test", () => {
  /** A list event delivered at `t` ms on the fake clock, with the content at offset `y` points. */
  function delivered(clock: { now: number }, t: number, y: number) {
    clock.now = t;
    return { offset: { x: 0, y } };
  }

  /** Plays one drag through the handlers: begin at the first point, a scroll at each later one, release at the last. */
  function drag(handlers: ScrollKeyboardDismissHandlers, clock: { now: number }, points: [t: number, y: number][]) {
    const [begin, ...rest] = points;
    const release = rest.pop()!;
    handlers.onScrollDragStart(delivered(clock, begin[0], begin[1]));
    for (const [t, y] of rest) handlers.onScroll(delivered(clock, t, y));
    handlers.onScrollDragEnd(delivered(clock, release[0], release[1]));
  }

  const ANDROID_10 = { os: "android", version: "29" } as const;
  const ANDROID_11 = { os: "android", version: "30" } as const;

  /** A keyboard of the given shift, the calls the hook makes to it, in order, and what it put off until later. */
  function keyboard(shift: number, device: Parameters<typeof scrollKeyboardDismissMode>[0] = ANDROID_10) {
    const clock = { now: 0 };
    const board = { shift };
    const calls: string[] = [];
    const later: (() => void)[] = [];
    const env: ScrollKeyboardDismissEnv = {
      now: () => clock.now,
      shift: () => board.shift,
      blur: () => {
        calls.push("blur");
      },
      dismiss: () => {
        calls.push("dismiss");
      },
      later: (run) => {
        later.push(run);
      },
    };
    const runLater = () => {
      for (const run of later.splice(0)) run();
    };
    return { clock, board, calls, runLater, handlers: createScrollKeyboardDismiss(env, device) };
  }

  /** A flick toward older messages: 120 points in 40 ms is 3 points per millisecond. */
  const FLICK: [t: number, y: number][] = [
    [1000, 1000],
    [1040, 880],
    [1080, 760],
  ];

  describe("the chat list's keyboardDismissMode", () => {
    test("follows the finger on iOS and on Android 11 (API 30) and later", () => {
      expect(scrollKeyboardDismissMode({ os: "ios", version: "18.2" })).toBe("interactive");
      for (const version of ["30", "34", "36"]) expect(scrollKeyboardDismissMode({ os: "android", version })).toBe("interactive");
    });

    // NSH runs "interactive" as "on-drag" there, which closes the keyboard on a peek-scroll's first pixel.
    test("is off before Android 11", () => {
      for (const version of ["26", "29"]) expect(scrollKeyboardDismissMode({ os: "android", version })).toBe("none");
    });

    test("is off without a software keyboard", () => {
      for (const os of ["macos", "web"] as const) expect(scrollKeyboardDismissMode({ os, version: "26.1" })).toBe("none");
    });
  });

  // From Android 11 a drag that reaches the keyboard takes it along, and NSH settles it as the finger lifts: the drag's end
  // arrives before the keyboard's new height does.
  describe("chat history flick next to the interactive drag on Android 11+", () => {
    test("leaves a keyboard the drag sent away alone", () => {
      const { clock, board, calls, runLater, handlers } = keyboard(320, ANDROID_11);
      drag(handlers, clock, FLICK);
      expect(calls).toEqual([]);
      board.shift = 0;
      runLater();
      expect(calls).toEqual([]);
    });

    test("closes a keyboard the finger never reached, once", () => {
      const { clock, calls, runLater, handlers } = keyboard(320, ANDROID_11);
      drag(handlers, clock, FLICK);
      runLater();
      runLater();
      expect(calls).toEqual(["blur", "dismiss"]);
    });
  });

  describe("chat history keyboard dismissal on Android before 11", () => {
    test("closes the keyboard, and blurs the input, on a flick above 1.5 points per millisecond", () => {
      // 120 points in 40 ms: 3 points per millisecond.
      const { clock, calls, handlers } = keyboard(320);
      drag(handlers, clock, [
        [1000, 1000],
        [1040, 880],
        [1080, 760],
      ]);
      expect(calls).toEqual(["blur", "dismiss"]);
    });

    test("leaves a hardware keyboard's focused composer alone", () => {
      const { clock, calls, handlers } = keyboard(0);
      drag(handlers, clock, [
        [1000, 1000],
        [1040, 880],
        [1080, 760],
      ]);
      expect(calls).toEqual([]);
    });

    test("scrolls with no drag start (momentum, a programmatic scroll) dismiss nothing", () => {
      const { clock, calls, handlers } = keyboard(320);
      handlers.onScroll(delivered(clock, 1040, -120));
      handlers.onScrollDragEnd(delivered(clock, 1080, -240));
      expect(calls).toEqual([]);
    });

    test("a release ends the gesture: a second release with no new drag dismisses nothing", () => {
      const { clock, calls, handlers } = keyboard(320);
      drag(handlers, clock, [
        [1000, 0],
        [1040, -120],
        [1080, -240],
      ]);
      handlers.onScrollDragEnd(delivered(clock, 1200, -400));
      expect(calls).toEqual(["blur", "dismiss"]);
    });

    test("each event is timed when it is delivered", () => {
      // The same offsets read 1.5 points per millisecond when the release is delivered at 1200 ms (not past the
      // threshold) and 1.67 when it is delivered at 1190 ms (past it).
      const late = keyboard(320);
      late.handlers.onScrollDragStart(delivered(late.clock, 1000, 0));
      late.handlers.onScroll(delivered(late.clock, 1100, -150));
      late.handlers.onScrollDragEnd(delivered(late.clock, 1200, -300));
      expect(late.calls).toEqual([]);

      const early = keyboard(320);
      early.handlers.onScrollDragStart(delivered(early.clock, 1000, 0));
      early.handlers.onScroll(delivered(early.clock, 1100, -150));
      early.handlers.onScrollDragEnd(delivered(early.clock, 1190, -300));
      expect(early.calls).toEqual(["blur", "dismiss"]);
    });
  });

  describe("chat history keyboard dismissal on iOS", () => {
    test("closes on a flick as it is released, next to the interactive drag", () => {
      const { clock, calls, handlers } = keyboard(320, { os: "ios", version: "18.2" });
      drag(handlers, clock, FLICK);
      expect(calls).toEqual(["blur", "dismiss"]);
    });
  });
});
