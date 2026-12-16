// The stream view's scroll decisions: when the scroll-to-bottom button's state actually changes, and
// which message the reader is in. Kept pure so a scroll's worth of events can be replayed through them
// and counted; the view applies what they decide.
//
// The remembered reading row (where the chat reopens) is the one at the viewport's top: a row partly
// scrolled off still counts, and a top row carrying no message reads back to the last row above it that
// does. `readingMessageIDFromViewable` starts that same scan at the first viewable row instead (any
// visible pixel, `itemVisibleThreshold: 0`), which the native list reports only when the visible rows
// change, not on every scroll frame. The outline rail's current prompt uses `readingMessageIDAtLine`:
// the last message whose top sits at or above a reading line a quarter down the viewport, walked over
// measured row heights from the list's measured scroll position.

/** Within this distance of the end the reader counts as at the bottom (`AUTO_SCROLL_BOTTOM_THRESHOLD_PX`). */
export const NEAR_BOTTOM_THRESHOLD = 64;

/** How far below the viewport's top the outline rail's reading line sits. */
export const READING_LINE_FRACTION = 0.25;

/** A sequence of rows to read by index: an array or a List source. */
export interface RowSequence<T> {
  readonly length: number;
  at(index: number): T | undefined;
}

/** The least of a row the reading scan needs. */
export interface ReadingRowLike {
  readonly item: { readonly messageId?: string };
}

/** A row the reading-line scan walks: it also needs the item's id to look up its measured height. */
export interface ReadingLineRowLike extends ReadingRowLike {
  readonly item: { readonly id?: string; readonly messageId?: string };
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
export function readingMessageIDAtOrBefore(rows: RowSequence<ReadingRowLike>, index: number): string | null {
  for (let i = Math.min(index, rows.length - 1); i >= 0; i--) {
    const messageId = rows.at(i)!.item.messageId;
    if (messageId) return messageId;
  }
  return null;
}

/** The same scan from a viewability report: the smallest viewable index is the topmost visible row. */
export function readingMessageIDFromViewable(
  rows: RowSequence<ReadingRowLike>,
  viewableItems: readonly ViewableIndexLike[],
): string | null {
  let first: number | null = null;
  for (const token of viewableItems) {
    if (first === null || token.index < first) first = token.index;
  }
  return first === null ? null : readingMessageIDAtOrBefore(rows, first);
}

/** Within this of the end the List counts as at it and follows the end by itself (NSH core/list.rs `PIN_SLACK`). */
export const END_SLACK = 2;

/** Following a sent prompt to the transcript's end (`followingSend`). */
export interface SendFollowState {
  readonly following: boolean;
}

export const NOT_FOLLOWING_SEND: SendFollowState = { following: false };

/** The send's explicit `scrollToEnd` starts following the transcript's end. */
export function sendScrollToEnd(): SendFollowState {
  return { following: true };
}

/** A reader gesture (wheel, drag, key, a reveal) stops following. */
export function cancelSendFollow(): SendFollowState {
  return NOT_FOLLOWING_SEND;
}

export interface SendFollowStep {
  readonly state: SendFollowState;
  /** Scroll to the end again once the List has taken the new last row. */
  readonly scroll: boolean;
}

/**
 * A new last row arrived while following a sent prompt: until the list is at its end (`END_SLACK`),
 * scroll to the end again; at the end the List follows by itself, so following stops.
 */
export function followSentRow(state: SendFollowState, endDistance: number): SendFollowStep {
  if (!state.following) return { state, scroll: false };
  if (endDistance <= END_SLACK) return { state: cancelSendFollow(), scroll: false };
  return { state, scroll: true };
}

/** A scroll reports the end (`END_SLACK`): the List follows it by itself, so following stops. */
export function sendFollowReachedEnd(state: SendFollowState, endDistance: number): SendFollowState {
  return endDistance <= END_SLACK ? cancelSendFollow() : state;
}

/** The stream's last row as the follow decision needs it. */
export interface LastRowLike {
  readonly item: { readonly id: string };
}

/** The transcript's last row identity: changes when a row is added or the last row is replaced (`lastRow`). */
export function lastRowKey(rows: RowSequence<LastRowLike>): string {
  const last = rows.at(-1);
  return `${rows.length}:${last?.item.id ?? ""}`;
}

/**
 * The last message-bearing row whose top sits at or above `lineY` (points below the viewport's
 * top), walking down from `firstIndex`, whose top sits `offsetIntoFirst` points below the viewport's
 * top (negative: it starts below the top, such as after a header or padding). `heightOf` returns
 * the row's measured height, or undefined while it is unknown: the walk stops there rather than
 * guess, keeping the last row it proved. When the line is above the first row (a header taller
 * than the line), the last message at or before `firstIndex` stands in.
 */
export function readingMessageIDAtLine(
  rows: RowSequence<ReadingLineRowLike>,
  heightOf: (row: ReadingLineRowLike) => number | undefined,
  firstIndex: number,
  offsetIntoFirst: number,
  lineY: number,
): string | null {
  if (!rows.length) return null;
  const first = Math.max(0, Math.min(firstIndex, rows.length - 1));
  let top = -offsetIntoFirst;
  let messageId: string | null = null;
  for (let index = first; index < rows.length && top <= lineY; index++) {
    const row = rows.at(index)!;
    if (row.item.messageId) messageId = row.item.messageId;
    const height = heightOf(row);
    if (height === undefined || !(height > 0)) break;
    top += height;
  }
  return messageId ?? readingMessageIDAtOrBefore(rows, first);
}
