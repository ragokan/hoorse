// TextView reads a reply's HTML itself (markdown.tsx parses with `html: true`). Where its reading would show less than
// the reply says, the source is mended first:
// - A CDATA section that starts a block shows its tail (`here ]]>`, NSH d596c3c). Every CDATA section goes, as
//   comments, processing instructions and `<!DOCTYPE>` do in TextView.
// - A tag TextView does not read shows as written (`<custom>`, `<marquee>`), and a few it reads drop their text
//   (`<textarea>`, `<svg>`, `<video>`, `<title>` ...). Those tags go and their text stays, as do `<span>` and `<font>`:
//   the colours they give (`style="color: …"`, `color`) are not the theme's, and may not read on it. `<script>` and
//   `<style>` stay for TextView to drop with their text: nothing in a reply runs.
// Only HTML a CommonMark parse finds is mended (lezer, HTML on, as TextView reads it), never code; a text with no such
// tag outside fenced code is not parsed. Hidden characters in HTML code (`<code>`, `<pre>`) are written out, as
// hidden-code.ts does for Markdown code.
import { parser as commonMark } from "@lezer/markdown";
import { hasHiddenCharacters, showHiddenCharacters } from "@hoorse/protocol/hidden-characters";

/** The tags TextView reads with `html: true` (NSH d596c3c) and the timeline keeps: drawn as their kind, or their text shown. */
const READ_TAGS = new Set(
  "a abbr acronym address area article aside b base bdi bdo big blockquote body br button caption center cite code col colgroup data dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i img input ins kbd label legend li link main map mark math menu meta meter nav nobr ol optgroup output p param picture pre progress q rp rt ruby s samp search section slot small source strike strong sub summary sup table tbody td tfoot th thead time tr track tt u ul var wbr".split(" "),
);
/** TextView drops these with their text, which is meant: they are code a page would run or apply. */
const DROPPED_TAGS = new Set(["script", "style"]);
// CommonMark's open and closing tags.
const ATTRIBUTE = String.raw`\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>\x60]+|'[^']*'|"[^"]*"))?`;
const TAG = new RegExp(String.raw`<\/?([A-Za-z][A-Za-z0-9-]*)(?:${ATTRIBUTE})*\s*\/?>`, "g");
const CDATA = /<!\[CDATA\[[\s\S]*?\]\]>/g;
// A CDATA section, or the start of a tag (its name): what may need mending, before any parse.
const MAY_MEND = /<!\[CDATA\[|<\/?([A-Za-z][A-Za-z0-9-]*)/g;
const HTML_CODE = /<(code|pre)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const HTML_CODE_OR_ANCHOR = /<(code|pre)\b[^>]*>[\s\S]*?<\/\1\s*>|<a\b[^>]*>/gi;

const unread = (name: string): boolean => {
  const tag = name.toLowerCase();
  return !READ_TAGS.has(tag) && !DROPPED_TAGS.has(tag);
};

/**
 * Strict line-start fenced-code ranges from `from` (a line start with no fence open there), used
 * only to prove a `<` cannot be an HTML node and to find closed-fence boundaries in a streaming
 * tail. Deliberately narrower than Lezer's fences (no list/quote-indented fences beyond `>` marks):
 * a fence this misses merely takes today's parse path, it never changes the result.
 */
export function fencedRanges(source: string, from = 0): [number, number][] {
  const ranges: [number, number][] = [];
  let fence: { ch: string; len: number; start: number } | null = null;
  let pos = from;
  while (pos <= source.length) {
    const nl = source.indexOf("\n", pos);
    const end = nl < 0 ? source.length : nl;
    const m = /^ {0,3}(?:>[ \t]?)*(`{3,}|~{3,})(.*)$/.exec(source.slice(pos, end));
    if (fence) {
      if (m && m[1]![0] === fence.ch && m[1]!.length >= fence.len && /^\s*$/.test(m[2]!)) {
        ranges.push([fence.start, end]);
        fence = null;
      }
    } else if (m && !(m[1]![0] === "`" && m[2]!.includes("`"))) fence = { ch: m[1]![0]!, len: m[1]!.length, start: pos };
    if (nl < 0) break;
    pos = nl + 1;
  }
  if (fence) ranges.push([fence.start, source.length]);
  return ranges;
}

/** Whether the text has a CDATA section or a tag TextView does not read outside fenced code. */
function mayNeedMending(source: string): boolean {
  let fences: [number, number][] | undefined;
  for (const match of source.matchAll(MAY_MEND)) {
    if (match[1] !== undefined && !unread(match[1])) continue;
    fences ??= fencedRanges(source);
    if (!fences.some(([start, end]) => match.index >= start && match.index < end)) return true;
  }
  return false;
}

/**
 * Hidden characters written out in HTML code: on screen as text (TextView's HTML reading takes `<U+200B>` for a tag), in a
 * turn's Copy as written, and in `<a>` tags (their `href`) too.
 */
export function revealHiddenHtml(source: string, copy = false): string {
  if (!hasHiddenCharacters(source) || !/<(?:code|pre|a)\b/i.test(source)) return source;
  return source.replace(copy ? HTML_CODE_OR_ANCHOR : HTML_CODE, (html: string) =>
    copy ? showHiddenCharacters(html) : showHiddenCharacters(html).replace(/<(U\+[\dA-F]{4,6})>/g, "&lt;$1&gt;"),
  );
}

/** The text TextView reads: CDATA sections and the tags it does not read taken out, their text kept. */
export function readableHtml(text: string): string {
  const source = revealHiddenHtml(text);
  if (!source.includes("<") || !mayNeedMending(source)) return source;
  let result = "";
  let cursor = 0;
  commonMark.parse(source).iterate({
    enter: (node) => {
      if (node.name !== "HTMLBlock" && node.name !== "HTMLTag") return undefined;
      const html = source.slice(node.from, node.to).replace(CDATA, "");
      result += source.slice(cursor, node.from) + html.replace(TAG, (tag: string, name: string) => (unread(name) ? "" : tag));
      cursor = node.to;
      return false;
    },
  });
  return result + source.slice(cursor);
}
