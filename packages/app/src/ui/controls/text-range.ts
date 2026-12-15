// Scrolling a List to a text range inside one of its rows (find in chat's match in a long message): the
// source scrolls the DOM range into view; NSH has no text-range scrolling, so the range's lines are found
// in the text's `onTextLayout` lines and the list is scrolled by the distance the measurements give.
import type { Bounds, ListRef, TextLayoutLine, ViewRef } from "nsh";

/** A laid-out line as `onTextLayout` reports it (only these fields are read). */
export type TextRangeLine = Pick<TextLayoutLine, "text" | "bounds">;

/**
 * The box of the lines the UTF-16 range `start..end` covers in a laid-out text, in the text's content box
 * (`onTextLayout`'s coordinates); `null` when the range is not in the lines. Pass the text's `content` (the
 * string it shows, its spans' texts joined) to place the lines exactly: a line's `text` may leave out the
 * break or the spaces it wrapped at. Without it the lines' texts are taken as back to back.
 */
export function textRangeLineBounds(lines: readonly TextRangeLine[], start: number, end = start, content?: string): Bounds | null {
  if (!lines.length || start < 0) return null;
  // Where each line starts in the content; a line owns everything up to the next one's start (its break,
  // the spaces it wrapped at).
  const starts: number[] = [];
  let cursor = 0;
  for (const line of lines) {
    let at = cursor;
    if (content !== undefined && line.text) {
      const found = content.indexOf(line.text, cursor);
      if (found >= 0) at = found;
    }
    starts.push(at);
    cursor = at + line.text.length;
  }
  if (start > (content?.length ?? cursor)) return null;
  const owner = (offset: number) => {
    let index = 0;
    while (index + 1 < starts.length && starts[index + 1] <= offset) index++;
    return index;
  };
  const first = owner(start);
  const last = owner(Math.max(start, end - 1));
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  for (let index = first; index <= last; index++) {
    const box = lines[index].bounds;
    left = Math.min(left, box.origin.x);
    right = Math.max(right, box.origin.x + box.size.width);
  }
  const top = lines[first].bounds.origin.y;
  const bottom = lines[last].bounds.origin.y + lines[last].bounds.size.height;
  return { origin: { x: left, y: top }, size: { width: right - left, height: bottom - top } };
}
export interface RevealTextRangeOptions {
  /** The vertical `List` to scroll. */
  list: ListRef;
  /** The `Text` the range is in (its ref), inside a row the list has laid out. */
  text: ViewRef;
  /** The text's latest `onTextLayout` lines. */
  lines: readonly TextRangeLine[];
  /** UTF-16 offsets in the text's content. */
  start: number;
  end?: number;
  /** The text's content, to place the lines exactly (see `textRangeLineBounds`). */
  content?: string;
  /** Where the range's middle goes in the list's viewport: 0 its top, 0.5 its middle (default), 1 its bottom. */
  position?: number;
  animated?: boolean;
}

/**
 * Scrolls a vertical `List` so the lines of a text range sit at `position` of its viewport. Scroll the range's
 * row into view first (`scrollToIndex`), then call this once its text has laid out (`onTextLayout`): rows out of
 * view are not laid out. Resolves `false` when the range is not in the lines or a view is not in the tree.
 */
export async function revealTextRange(options: RevealTextRangeOptions): Promise<boolean> {
  const box = textRangeLineBounds(options.lines, options.start, options.end, options.content);
  if (!box) return false;
  const [text, list, position] = await Promise.all([options.text.measure(), options.list.measure(), options.list.measureScrollPosition()]);
  if (!text || !list || !position) return false;
  const rangeMiddle = text.pagePosition.y + box.origin.y + box.size.height / 2;
  const target = list.pagePosition.y + list.bounds.size.height * (options.position ?? 0.5);
  const delta = rangeMiddle - target;
  options.list.scrollToIndex({ index: position.index, viewOffset: -(position.offset + delta), animated: options.animated ?? false });
  return true;
}