// `#671` mentions: where the `#` list opens, and which `#N`s a sent message links. The same word-start and code
// rules as `$` (skill-mention.ts): a `#` is a mention only at the start of the text, after whitespace or an opening bracket, and outside
// code, so `C#`, `a#b`, a URL's fragment, code and a Markdown heading (`# Title`) are text.
import { findActiveMention, type MentionRange } from "./mention";
import { beginsWord, codeRanges, inCode } from "./skill-mention";

/** What follows the `#`: nothing yet, or a word that starts with a letter or digit and goes on with letters, digits, `_` and `-`. */
const NOT_A_HASH_WORD = /^[^\p{L}\p{N}]|[^\p{L}\p{N}_-]/u;

/** A `#` that starts a line (up to three spaces in) and, with up to five more `#`, is followed by a space is a Markdown heading's marker. */
function isHeading(text: string, at: number) {
  if (!/^#{0,5}[ \t]/.test(text.slice(at + 1))) return false;
  return /^ {0,3}$/.test(text.slice(text.lastIndexOf("\n", at - 1) + 1, at));
}

export function findActiveHashMention(input: { text: string; cursorIndex: number }): MentionRange | null {
  return findActiveMention({
    ...input,
    trigger: "#",
    endsQuery: NOT_A_HASH_WORD,
    canStart: (text, at) => beginsWord(text, at) && !isHeading(text, at) && !inCode(codeRanges(text), at),
  });
}

/** The longest number a `#N` takes: the plugin's `HASH_SEARCH.maxDigits`. */
const MAX_DIGITS = 7;
/** Numbers one send looks up: the plugin's `HASH_SEARCH.maxNumbers`. */
export const MAX_HASH_NUMBERS = 8;

/** A `#N` of a message: `token` is the text to match (`#671`, or a picked `owner/repo#671`), `end` where its link goes. */
export interface HashMention {
  token: string;
  number: number;
  end: number;
}

/** The number of a token's `#N`, when it is a number the plugin takes (no leading zero, at most 7 digits). */
function numberOf(digits: string): number | undefined {
  return digits.length <= MAX_DIGITS && /^[1-9]\d*$/.test(digits) ? Number(digits) : undefined;
}

/** What a mention's end may be followed by: not a word, not a link already there (` (https://…)` or Markdown's `](`). */
function endsMention(text: string, end: number) {
  return !/^[\p{L}\p{N}_]/u.test(text.slice(end, end + 1)) && !text.startsWith(" (https://", end) && !text.startsWith("](", end);
}

/**
 * The `#N`s of a message that could name an issue or pull request: each `#N` at a word start outside code, and each of
 * `picked`'s tokens (a pick that was made with its repository, `owner/repo#N`). In text order.
 */
export function hashMentions(text: string, picked: ReadonlyMap<string, unknown> = new Map()): HashMention[] {
  const tokens = [...picked.keys()].filter((token) => token.includes("/"));
  if (!text.includes("#")) return [];
  const code = codeRanges(text);
  const found: (HashMention & { start: number })[] = [];
  for (const match of text.matchAll(/#(\d+)/g)) {
    const number = numberOf(match[1]!);
    const start = match.index!;
    const end = start + match[0].length;
    if (number !== undefined && beginsWord(text, start) && !inCode(code, start) && endsMention(text, end))
      found.push({ token: match[0], number, start, end });
  }
  for (const token of tokens) {
    const number = numberOf(token.slice(token.lastIndexOf("#") + 1));
    if (number === undefined) continue;
    for (let start = text.indexOf(token); start >= 0; start = text.indexOf(token, start + token.length)) {
      const end = start + token.length;
      if (beginsWord(text, start) && !inCode(code, start) && endsMention(text, end)) found.push({ token, number, start, end });
    }
  }
  return found.sort((a, b) => a.start - b.start).map(({ token, number, end }) => ({ token, number, end }));
}

/**
 * `text` with ` (url)` after each mention `urlOf` knows: `#671 (https://github.com/o/r/issues/671)`. The user's words stay
 * as typed, so the sentence reads as written, and the agent gets the address beside the number: a URL in parentheses ends where
 * the parenthesis does, which a trailing `'s` or `.` of the sentence cannot do to a bare URL.
 */
export function insertHashLinks(text: string, mentions: readonly HashMention[], urlOf: (mention: HashMention) => string | undefined): string {
  let linked = text;
  for (const mention of mentions.toSorted((a, b) => b.end - a.end)) {
    const url = urlOf(mention);
    if (url) linked = `${linked.slice(0, mention.end)} (${url})${linked.slice(mention.end)}`;
  }
  return linked;
}