// The text the Markdown engine reads: a reply's source as TextView reads it (its HTML mended by reply-html.ts, hidden
// characters in code written out by hidden-code.ts). Line breaks are left as written: TextView's preserveLineBreaks
// keeps them (MD4C's hardSoftBreaks).
//
// Memoised in a small cache keyed by the source text. The transcript's List recycles its cells:
// scrolling away and back hands a cell a text it rendered before, and a one-entry memo misses on
// every such recycle, re-running the whole pipeline. A hit returns the identical source string.
//
// Only settled texts are kept. A streaming message is a new text on every reveal frame (a longer
// prefix, 60 a second): remembering each would fill the cache with prefixes nobody reads again, push
// out the rows scrolling hands back, and hold a message's size over and over. It uses a one-entry
// memo (a text read again between renders: Find counting and marking).
import { hasHiddenCharacters } from "@hoorse/protocol/hidden-characters";
import { revealHiddenCode } from "./hidden-code";
import { fencedRanges, readableHtml } from "./reply-html";

/** Message sources retained for recycled cells: a screenful of rows and the pages either side of it. */
export const ENGINE_SOURCE_CACHE_LIMIT = 128;
/** Characters retained at most (each entry counts its text and its source): about 1 to 2 MB of strings. */
export const ENGINE_SOURCE_CACHE_CHARS = 1_000_000;

/** Values by text, the least recently read dropped first: `limit` of them and `maxChars` characters (`cost`) at most, none over a quarter of `maxChars`. */
export class TextCache<Value> {
  private readonly kept = new Map<string, Value>();
  chars = 0;

  constructor(
    private readonly limit: number,
    private readonly maxChars: number,
    private readonly cost: (text: string, value: Value) => number,
  ) {}

  get size(): number {
    return this.kept.size;
  }

  get(text: string): Value | undefined {
    const value = this.kept.get(text);
    // Refresh recency: a text being re-rendered is one being scrolled between.
    if (value !== undefined) {
      this.kept.delete(text);
      this.kept.set(text, value);
    }
    return value;
  }

  /** Keeps a text `get` does not have. */
  add(text: string, value: Value): void {
    const size = this.cost(text, value);
    // One long message must not flush the rest.
    if (size > this.maxChars / 4) return;
    this.kept.set(text, value);
    this.chars += size;
    for (const [oldest, dropped] of this.kept) {
      if (this.kept.size <= this.limit && this.chars <= this.maxChars) break;
      this.kept.delete(oldest);
      this.chars -= this.cost(oldest, dropped);
    }
  }
}

const cache = new TextCache<string>(ENGINE_SOURCE_CACHE_LIMIT, ENGINE_SOURCE_CACHE_CHARS, (text, source) => text.length + source.length);
let latest: { text: string; source: string } | null = null;
let hits = 0;
let misses = 0;

function preprocess(text: string): string {
  return revealHiddenCode(readableHtml(text));
}

// Streaming only: completed blocks do not change as a reply grows, so the stable prefix (up to the
// last safe blank-line boundary) is preprocessed once, segment by segment, and only the arriving
// tail runs the chain per chunk. A boundary is safe when fences are closed, no
// comment/CDATA/PI/pre/script/style/textarea/code/summary/<a> span is unclosed, and the next line
// starts unindented, outside a quote and not at a `<`: every pass then reads the tail as it would
// in the whole text. Anything unsure keeps the last safe point (or 0: today's cost, same output).
let streamText = "";
let streamStableLen = 0;
let streamStableSource = "";
let streamLastSource: string | null = null;

const SPANS: [RegExp, RegExp][] = [
  [/<!--/g, /-->/g],
  [/<!\[CDATA\[/g, /\]\]>/g],
  [/<\?/g, /\?>/g],
  [/<(pre|script|style|textarea)\b/gi, /<\/(pre|script|style|textarea)\s*>/gi],
  [/<code\b/gi, /<\/code\s*>/gi],
  [/<summary\b/gi, /<\/summary\s*>/gi],
  [/<a[\s>]/gi, /<\/a\s*>/gi],
];
const countOf = (text: string, re: RegExp): number => (text.match(re) ?? []).length;
const hasUnclosedSpan = (text: string): boolean => SPANS.some(([open, close]) => countOf(text, open) !== countOf(text, close));

function safeStreamingBoundary(text: string, from: number): number {
  const fences = fencedRanges(text, from);
  let last = from;
  let pos = from;
  while (pos < text.length) {
    const nl = text.indexOf("\n", pos);
    if (nl < 0) break;
    const line = text.slice(pos, nl);
    pos = nl + 1;
    // No segment starts at a `<` line, a blank line, or the (not yet known) first line after the
    // current prefix: an HTML block there may run on past it, so the tail keeps that tag until a
    // later boundary past it.
    if (line.trim() === "" && !fences.some(([start, end]) => pos > start && pos < end) && pos < text.length && text[pos] !== " " && text[pos] !== "\t" && text[pos] !== ">" && text[pos] !== "<" && text[pos] !== "\n" && !hasUnclosedSpan(text.slice(from, pos))) last = pos;
  }
  return last;
}

// The last line of the text whose fence opens the arriving tail, and the marks that opened it: null outside one.
let streamFence: { marks: string; line: number } | null = null;

/**
 * Whether the tail is a fence still open with no hidden character in it: every pass leaves such code as written, so
 * only the lines that arrived are read, not the whole block again. Any other tail takes the chain.
 */
function tailIsPlainOpenFence(text: string): boolean {
  let line = streamFence?.line ?? streamStableLen;
  let marks = streamFence?.marks;
  streamFence = null;
  if (hasHiddenCharacters(text.slice(line))) return false;
  for (let end = text.indexOf("\n", line); end >= 0; end = text.indexOf("\n", line)) {
    const [, run, rest] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text.slice(line, end)) ?? [];
    if (marks === undefined) {
      // The boundary starts at an unindented line; backticks after backticks are an inline span.
      if (!run || (run[0] === "`" && rest!.includes("`"))) return false;
      marks = run;
    } else if (run?.startsWith(marks) && !rest!.trim()) return false;
    line = end + 1;
  }
  if (marks === undefined) return false;
  streamFence = { marks, line };
  return true;
}

function streamingEngineSource(text: string): string {
  if (text === streamText && streamLastSource !== null) {
    hits += 1;
    return streamLastSource;
  }
  misses += 1;
  if (!text.startsWith(streamText)) {
    streamStableLen = 0;
    streamStableSource = "";
    streamFence = null;
  }
  if (!tailIsPlainOpenFence(text)) {
    const boundary = safeStreamingBoundary(text, streamStableLen);
    if (boundary > streamStableLen) {
      streamStableSource += preprocess(text.slice(streamStableLen, boundary));
      streamStableLen = boundary;
    }
  }
  const tail = text.slice(streamStableLen);
  streamText = text;
  streamLastSource = streamStableSource + (streamFence ? tail : preprocess(tail));
  return streamLastSource;
}

/** `streaming`: the text is still arriving, so it is not kept (only the last read is remembered). */
export function engineSource(text: string, streaming = false): string {
  if (streaming) return streamingEngineSource(text);
  const cached = cache.get(text);
  if (cached !== undefined) {
    hits += 1;
    return cached;
  }
  if (latest?.text === text) {
    hits += 1;
    cache.add(text, latest.source);
    return latest.source;
  }
  misses += 1;
  const source = preprocess(text);
  latest = { text, source };
  cache.add(text, source);
  return source;
}

/** Cache readings since load: live entries, the characters they hold, and the hits/misses that decide whether scrolling pays. */
export function engineSourceCacheStats(): { size: number; chars: number; hits: number; misses: number } {
  return { size: cache.size, chars: cache.chars, hits, misses };
}
