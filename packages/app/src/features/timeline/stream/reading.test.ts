// Merged from several smaller test files: each former file keeps its tests under its own describe.
// Run: nsh test src/features/timeline/stream/reading.test.ts
import { expect, test, describe } from "nsh/test";
import { readingPositionKey, recallReadingPosition, rememberReadingPosition } from "./reading-memory";
import {
  END_SLACK,
  NEAR_BOTTOM_THRESHOLD,
  NOT_FOLLOWING_SEND,
  cancelSendFollow,
  followSentRow,
  isNearBottom,
  lastRowKey,
  nearBottomWrite,
  readingMessageIDAtOrBefore,
  readingMessageIDFromViewable,
  sendFollowReachedEnd,
  sendScrollToEnd,
  type ReadingRowLike,
} from "./scroll-reading";

describe("reading-memory.test", () => {
  test("a reading place is kept apart by host and session", () => {
    const key = readingPositionKey("host-a", "ses_one");
    expect(recallReadingPosition(key)).toBeNull();
    rememberReadingPosition(key, "msg_1");
    expect(recallReadingPosition(key)).toBe("msg_1");
    expect(recallReadingPosition(readingPositionKey("host-a", "ses_two"))).toBeNull();
    expect(recallReadingPosition(readingPositionKey("host-b", "ses_one"))).toBeNull();
  });

  test("leaving at the bottom forgets the place", () => {
    const key = readingPositionKey("host-c", "ses_three");
    rememberReadingPosition(key, "msg_9");
    rememberReadingPosition(key, null);
    expect(recallReadingPosition(key)).toBeNull();
  });
});

describe("scroll-reading.test", () => {
  const row = (messageId?: string): ReadingRowLike => ({ item: { messageId } });
  const rows = (...ids: (string | undefined)[]) => ids.map(row);

  describe("nearBottom", () => {
    test("at the threshold from the end counts as near, past it does not", () => {
      // Content 1000 tall in a 400 viewport: at the end the distance from the bottom is 0.
      expect(isNearBottom(1000, 400, 600)).toBe(true);
      expect(isNearBottom(1000, 400, 600 - NEAR_BOTTOM_THRESHOLD)).toBe(true);
      expect(isNearBottom(1000, 400, 600 - NEAR_BOTTOM_THRESHOLD - 1)).toBe(false);
      // Shorter than the viewport: always near.
      expect(isNearBottom(300, 400, 0)).toBe(true);
    });

    test("a scroll inside one side writes nothing; only crossings write", () => {
      // One write per crossing, whatever the frame count on each side: simulate 60 frames a side.
      let current = true;
      const writes: boolean[] = [];
      const scrollTo = (offset: number) => {
        const write = nearBottomWrite(current, 1000, 400, offset);
        if (write !== null) {
          writes.push(write);
          current = write;
        }
      };
      for (let frame = 0; frame < 60; frame++) scrollTo(600 - frame); // gliding inside the threshold
      expect(writes).toEqual([]);
      scrollTo(600 - NEAR_BOTTOM_THRESHOLD - 1); // crosses out
      for (let frame = 0; frame < 60; frame++) scrollTo(400 - frame); // far from the end
      expect(writes).toEqual([false]);
      scrollTo(600 - NEAR_BOTTOM_THRESHOLD); // crosses back in, exactly at the threshold
      for (let frame = 0; frame < 60; frame++) scrollTo(600 - frame);
      expect(writes).toEqual([false, true]);
    });
  });

  describe("readingMessageIDAtOrBefore", () => {
    const lines = rows("m1", undefined, "m2", undefined, "m3");

    test("the row at the viewport's top is the reading row, partly scrolled off included", () => {
      // Index 2 is m2's row: one pixel of it left under the top edge still reads m2, not the
      // next fully-visible row and not the one above.
      expect(readingMessageIDAtOrBefore(lines, 2)).toBe("m2");
      expect(readingMessageIDAtOrBefore(lines, 4)).toBe("m3");
      expect(readingMessageIDAtOrBefore(lines, 0)).toBe("m1");
    });

    test("a top row with no message reads back to the last row above it that has one", () => {
      expect(readingMessageIDAtOrBefore(lines, 3)).toBe("m2");
      expect(readingMessageIDAtOrBefore(lines, 1)).toBe("m1");
    });

    test("past the end clamps to the last row; before the first or with none above reads null", () => {
      expect(readingMessageIDAtOrBefore(lines, 99)).toBe("m3");
      expect(readingMessageIDAtOrBefore(lines, -1)).toBeNull();
      expect(readingMessageIDAtOrBefore(rows(undefined, undefined), 1)).toBeNull();
      expect(readingMessageIDAtOrBefore([], 0)).toBeNull();
    });
  });

  describe("readingMessageIDFromViewable", () => {
    const lines = rows("m1", undefined, "m2", undefined, "m3");
    const tokens = (...indices: number[]) => indices.map((index) => ({ index }));

    test("the first viewable row (any pixel, threshold 0) is where the scan starts", () => {
      // Tokens may arrive in any order; the smallest index is the topmost visible row, even when
      // only a sliver of it is on screen (m2 at index 2, most of it scrolled off).
      expect(readingMessageIDFromViewable(lines, tokens(4, 2, 3))).toBe("m2");
      expect(readingMessageIDFromViewable(lines, tokens(3, 4))).toBe("m2");
      expect(readingMessageIDFromViewable(lines, tokens(0, 1))).toBe("m1");
    });

    test("nothing viewable reads null, so the previous reading stands", () => {
      expect(readingMessageIDFromViewable(lines, [])).toBeNull();
      expect(readingMessageIDFromViewable([], tokens(0))).toBeNull();
    });
  });
});

describe("send-follow.test", () => {
  test("the last row key changes when a row arrives or the last row is replaced", () => {
    const rows = (...ids: string[]) => ids.map((id) => ({ item: { id } }));
    expect(lastRowKey([])).toBe("0:");
    expect(lastRowKey(rows("a"))).toBe("1:a");
    expect(lastRowKey(rows("a", "b"))).toBe("2:b");
    expect(lastRowKey(rows("a", "c"))).toBe("2:c");
    expect(lastRowKey(rows("a", "b"))).toBe(lastRowKey(rows("a", "b")));
  });

  test("a sent prompt follows new last rows to the end, then stops; a reader gesture cancels it", () => {
    // No send yet: a new last row leaves the view where it is.
    expect(followSentRow(NOT_FOLLOWING_SEND, 400)).toEqual({ state: NOT_FOLLOWING_SEND, scroll: false });
    // The send's explicit scrollToEnd starts following.
    let state = sendScrollToEnd();
    expect(state.following).toBe(true);
    // Each new row arriving short of the end scrolls to the end again.
    for (const endDistance of [400, 180, END_SLACK + 1]) {
      const step = followSentRow(state, endDistance);
      expect(step).toEqual({ state: { following: true }, scroll: true });
      state = step.state;
    }
    // Reaching the end (within END_SLACK) stops following; later rows do not scroll.
    const reached = followSentRow(state, END_SLACK);
    expect(reached).toEqual({ state: NOT_FOLLOWING_SEND, scroll: false });
    expect(followSentRow(reached.state, 400).scroll).toBe(false);
    // A reader gesture cancels following even short of the end.
    state = sendScrollToEnd();
    state = cancelSendFollow();
    expect(state).toBe(NOT_FOLLOWING_SEND);
    expect(followSentRow(state, 400).scroll).toBe(false);
    // A scroll event at the end also stops following; one short of it leaves following on.
    state = sendScrollToEnd();
    expect(sendFollowReachedEnd(state, 120).following).toBe(true);
    expect(sendFollowReachedEnd(state, END_SLACK).following).toBe(false);
  });
});
