// `$skill` mentions: where the `$` list opens, which `$word`s a sent message attaches, and the pattern that finds them in
// a reply, with the reply's code ranges. Those match mdast's (CommonMark, indented code off), but NSH has no mdast, so the
// parse comes from `@lezer/markdown` (its CommonMark parser, `IndentedCode` removed):
// `FencedCode` and `InlineCode` are mdast's `code` and `inlineCode`, from their opening mark to their closing one.
import { parser as commonMark } from "@lezer/markdown";
import { findActiveMention, type MentionRange } from "./mention";

// A mention ends at whitespace, a quote, a bracket or another `$`. The punctuation prose puts
// after a mention (`$check.`, `$check,`) stays in the word; `resolveSkillMention` trims it. These
// are character-class bodies so `skillMentionPattern` can say the same rules in a regex.
const BREAK_CHARS = String.raw`\s"'\x60$<>()[\]{}`;
const BEFORE_CHARS = String.raw`\s([{`;
const TRAILING_CHARS = ".,;:!?";
const MENTION_BREAK = new RegExp(`[${BREAK_CHARS}]`);
const BEFORE_MENTION = new RegExp(`[${BEFORE_CHARS}]`);
const TRAILING_PUNCTUATION = new RegExp(`[${TRAILING_CHARS}]`);
// Indented code is prose here: a line the user indents is not a block of code.
const NO_INDENTED_CODE = commonMark.configure({ remove: ["IndentedCode"] });

/** Whether the trigger at `at` begins a word: `US$5`, `a$b`, `C#` and `$$` are not mentions. Shared with the `#` mention (hash-mention.ts). */
export function beginsWord(text: string, at: number) {
  return at === 0 || BEFORE_MENTION.test(text[at - 1]!);
}

/** The `[start, end)` source offsets of each code block and inline code span. */
function markdownCodeRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  NO_INDENTED_CODE.parse(text).iterate({
    enter: (node) => {
      if (node.name !== "FencedCode" && node.name !== "InlineCode") return undefined;
      ranges.push([node.from, node.to]);
      return false;
    },
  });
  return ranges;
}

/**
 * The `[start, end)` ranges the composer treats as code: what Markdown makes code, so a `$` is
 * text exactly where the sent message renders as code, plus each backtick that has no partner yet.
 * Its rest of the line is code, so a `$` typed after it, before the closing mark exists, is
 * already text.
 */
export function codeRanges(text: string): [number, number][] {
  const ranges = markdownCodeRanges(text);
  for (const { 0: run, index } of text.matchAll(/`+/g)) {
    // A backslash escapes a run's first backtick; any others still open a span.
    const at = index! + (text.slice(0, index).match(/\\*$/)![0].length % 2);
    if (at === index! + run.length || inCode(ranges, at)) continue;
    const lineEnd = text.indexOf("\n", at);
    ranges.push([at, lineEnd < 0 ? text.length : lineEnd]);
  }
  return ranges;
}

export function inCode(ranges: readonly (readonly [number, number])[], at: number) {
  return ranges.some(([start, end]) => at >= start && at < end);
}

export function findActiveSkillMention(input: { text: string; cursorIndex: number }): MentionRange | null {
  return findActiveMention({
    ...input,
    trigger: "$",
    endsQuery: MENTION_BREAK,
    canStart: (text, at) => beginsWord(text, at) && !inCode(codeRanges(text), at),
  });
}

/**
 * Every `$word` in a message that could name a skill: at a word start, outside code. `word` is the
 * run after the `$`, trailing punctuation included.
 */
export function skillMentionCandidates(text: string): { start: number; word: string }[] {
  const starts = Array.from(text.matchAll(/\$/g), ({ index }) => index!).filter((at) => beginsWord(text, at));
  if (!starts.length) return [];
  const code = codeRanges(text);
  return starts.flatMap((start) => {
    const word = text.slice(start + 1).split(MENTION_BREAK, 1)[0]!;
    return word && !inCode(code, start) ? [{ start, word }] : [];
  });
}

/**
 * A regex source that finds, in the prose of an assistant message, the `$skill` mentions the
 * composer would count: the ones `skillMentionCandidates` and `resolveSkillMention` accept.
 * Those two settle which skills the text names, outside code; the pattern then only has to keep
 * to a word start and a word end. Null when the text names none.
 */
export function skillMentionPattern(text: string, ids: ReadonlySet<string>): string | null {
  // The parse behind the candidates is worth running only for a message that has a skill's name.
  if (![...ids].some((id) => text.includes(`$${id}`))) return null;
  const named = new Set(skillMentionCandidates(text).flatMap(({ word }) => resolveSkillMention(word, ids) ?? []));
  if (!named.size) return null;
  const alternatives = [...named].map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return String.raw`(?<![^${BEFORE_CHARS}])\$(?:${alternatives.join("|")})(?=[${TRAILING_CHARS}]*(?:[${BREAK_CHARS}]|$))`;
}

/** The skill a candidate's word names, once the prose punctuation after it is trimmed. */
export function resolveSkillMention(word: string, ids: ReadonlySet<string>): string | undefined {
  for (let end = word.length; end > 0; end--) {
    const id = word.slice(0, end);
    if (ids.has(id)) return id;
    if (!TRAILING_PUNCTUATION.test(word[end - 1]!)) return undefined;
  }
  return undefined;
}