// The mention the caret is typing and what choosing one writes: the `@` file, `/` command and `$` skill finders share it.

export interface MentionRange {
  start: number;
  end: number;
  query: string;
}

/**
 * The mention the caret is typing: the last `trigger` before it that `canStart` accepts and whose
 * query, the text from the trigger to the caret, holds no `endsQuery` character.
 */
export function findActiveMention(input: {
  text: string;
  cursorIndex: number;
  trigger: string;
  endsQuery: RegExp;
  canStart: (text: string, at: number) => boolean;
}): MentionRange | null {
  const end = Math.max(0, Math.min(input.cursorIndex, input.text.length));
  const beforeCaret = input.text.slice(0, end);
  for (
    let start = beforeCaret.lastIndexOf(input.trigger);
    start >= 0;
    start = start === 0 ? -1 : beforeCaret.lastIndexOf(input.trigger, start - 1)
  ) {
    const query = beforeCaret.slice(start + 1);
    if (!input.endsQuery.test(query) && input.canStart(input.text, start)) return { start, end, query };
  }
  return null;
}

/**
 * `text` with `mention` replaced, and where the caret lands. A mention at the tail of the text
 * takes a trailing space when `pad` is set, so typing carries on past it.
 */
export function replaceMention(text: string, mention: MentionRange, replacement: string, pad: boolean) {
  const inserted = pad && mention.end === text.length ? `${replacement} ` : replacement;
  return {
    text: text.slice(0, mention.start) + inserted + text.slice(mention.end),
    caret: mention.start + inserted.length,
  };
}