// The stream view's scroll decisions: when the scroll-to-bottom button's state actually changes, and
// which message the reader is in. Kept pure so a scroll's worth of events can be replayed through them
// and counted (scroll-reading.test.ts); the view applies what they decide.
//
// The reading row is the one at the viewport's top: a row partly scrolled off still counts (the
// outline highlighted it when the top edge was measured with `measureScrollPosition`), and a top row
// carrying no message reads back to the last row above it that does. `readingMessageIDFromViewable`
// starts that same scan at the first viewable row instead (any visible pixel, `itemVisibleThreshold: 0`),
// which the native list reports only when the visible rows change, not on every scroll frame.

/** Within this distance of the end the reader counts as at the bottom (`AUTO_SCROLL_BOTTOM_THRESHOLD_PX`). */
export const NEAR_BOTTOM_THRESHOLD = 64;

/** The least of a row the reading scan needs. */
export interface ReadingRowLike {
  readonly item: { readonly messageId?: string };
}

/** One viewable row as the scan needs it (`List`'s `ViewToken`). */
export interface ViewableIndexLike {
  readonly index: number;
}

export function isNearBottom(contentHeight: number, viewportHeight: number, offsetY: number): boolean {
  return contentHeight - viewportHeight - offsetY <= NEAR_BOTTOM_THRESHOLD;
}

/**
 * The near-bottom value to write for a scroll event, or `null` when it is the one already held:
 * the button's state is discrete, so a scroll gliding inside one side writes nothing.
 */
export function nearBottomWrite(
  current: boolean,
  contentHeight: number,
  viewportHeight: number,
  offsetY: number,
): boolean | null {
  const next = isNearBottom(contentHeight, viewportHeight, offsetY);
  return next === current ? null : next;
}

/**
 * The last message-bearing row at or above `index` (clamped to the rows), or `null` when none of
 * them carries a message: the caller then keeps the reading it already has.
 */
export function readingMessageIDAtOrBefore(rows: readonly ReadingRowLike[], index: number): string | null {
  for (let i = Math.min(index, rows.length - 1); i >= 0; i--) {
    const messageId = rows[i]!.item.messageId;
    if (messageId) return messageId;
  }
  return null;
}

/** The same scan from a viewability report: the smallest viewable index is the topmost visible row. */
export function readingMessageIDFromViewable(
  rows: readonly ReadingRowLike[],
  viewableItems: readonly ViewableIndexLike[],
): string | null {
  let first: number | null = null;
  for (const token of viewableItems) {
    if (first === null || token.index < first) first = token.index;
  }
  return first === null ? null : readingMessageIDAtOrBefore(rows, first);
}
