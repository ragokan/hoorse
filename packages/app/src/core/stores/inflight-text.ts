// Where the text this client received for an in-flight text or reasoning part goes on the part as a
// page (or the timeline) shows it.

/** What this client received of an in-flight part (`SessionTimeline` holds it per message and kind). */
export interface HeldText {
  text: string;
  /**
   * Starts where the part's text starts: seen from its start event, or carried whole by its ended
   * event. Deltas alone are a tail (after a reset, a chat opened mid-part, a first-seen reply).
   */
  whole: boolean;
  /**
   * How much of `text`, from its start, the part as the timeline shows it is known to show: all of
   * it once a routed delta applied, 0 until one has (Hoorse's inflight-text.ts `verified`). A delta
   * of a whole part then need not compare the shown text with the held one, which on every token of
   * a long reply was a scan of the whole part, for every chat kept live. Whatever else writes the
   * part resets it to 0 (`SessionTimeline.unverifyHeld`: a page read, a page's application, an
   * ended text, a seeded kept page), and the next delta compares in full once. Optional here so a
   * held text built outside the timeline (a test case) reads as never verified.
   */
  verified?: number;
}

/**
 * The text a part shows once a page that reads it as `shown` lands:
 * - whole: the held text when the page's text is a shorter start of it (exact: repeats can't fool
 *   it), else the page's;
 * - tail: the page's when it holds the whole tail anywhere (a page that overtook the stream), else
 *   the tail placed after the longest start of it the page ends with; all of it on a page that
 *   shows "". The whole-tail test comes first: a page's last character equal to the tail's first
 *   would align them and append the tail again ("I like the cat" with "the ").
 */
export function heldTextOnPage(shown: string, held: HeldText): string {
  if (held.whole) return held.text.length > shown.length && held.text.startsWith(shown) ? held.text : shown;
  if (held.text === "" || shown.includes(held.text)) return shown;
  if (shown === "") return held.text;
  return shown + held.text.slice(overlap(shown, held.text));
}

/** Test hook: characters a whole-part comparison in `lacking` compared. QuickJS string methods are
 * read-only, so the per-delta cost is counted here instead of by spying on startsWith. */
export const inflightScan = { compared: 0 };

/**
 * What a live delta adds to a part showing `shown`, or undefined when the part already holds it.
 * `held` already includes `delta`.
 *
 * - Whole: the rest of the held text when the part shows a start of it; nothing while the part is
 *   ahead (the page showed text the stream is still delivering: what was received stays a start of
 *   it). A part that differs from the held text (it starts neither) takes the delta as it came.
 *   A part that shows what the last routed delta left it, and has not been written since, is a start
 *   of the held text: the length (`verified`) says so, and the comparison would only confirm it. A
 *   longer shown text is ahead of the stream whatever it starts with. The shortcut has no 64-char
 *   tail check: slicing an append-built string flattens it, the linear cost the verified length
 *   exists to remove. A part the shortcut does not prove takes each delta as it came then.
 * - Tail: nothing when the part already ends with the tail and this delta; else what the part lacks
 *   of them, aligned to its end; the whole tail on a part that shows "".
 */
export function lacking(shown: string, held: HeldText, delta: string): string | undefined {
  if (held.whole) {
    if (held.text.length <= shown.length) return shown.startsWith(held.text) ? undefined : delta;
    if (shown.length === (held.verified ?? 0)) return held.text.slice(shown.length);
    inflightScan.compared += shown.length;
    if (held.text.startsWith(shown)) return held.text.slice(shown.length);
    return shown.startsWith(held.text) ? undefined : delta;
  }
  if (shown === "") return held.text;
  if (shown.endsWith(held.text)) return undefined;
  const tail = delta ? held.text.slice(0, -delta.length) : held.text;
  if (!delta && shown.includes(tail)) return undefined;
  return tail.slice(overlap(shown, tail)) + delta;
}

/** The length of the longest start of `tail` that `shown` ends with, in linear time. */
export function overlap(shown: string, tail: string): number {
  if (shown.endsWith(tail)) return tail.length;
  const text = tail + "\u0000" + shown.slice(-tail.length);
  const border = new Array<number>(text.length).fill(0);
  for (let index = 1; index < text.length; index++) {
    let length = border[index - 1]!;
    while (length > 0 && text[index] !== text[length]) length = border[length - 1]!;
    if (text[index] === text[length]) length += 1;
    border[index] = length;
  }
  return border[text.length - 1] ?? 0;
}
