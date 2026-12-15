// HTML in a reply as the source shows it, by `normalizeMarkdownHtml` (components/markdown/html.ts), which source.ts
// `prepareMarkdownSource` runs on every text before the engine reads it,
// on every platform (images.ts `useMarkdownSource`): `<b>`/`<strong>` and `<i>`/`<em>` become `**` and `*`, `<code>` a
// code span, `<a href>` a link, `<img>` an image, `<br>` a hard break, `<summary>` a bold paragraph, `<details>`, block
// tags (`<p>`, `<div>`, `<h1>`, `<table>`, `<pre>` ...) and table cells paragraph breaks or spaces, and comments and
// every other tag go, their text staying (`<u>`, `<mark>`, `<sup>`, `<sub>`, `<small>`, `<kbd>`, `<span>` ...).
// The engine then reads what is left with raw HTML off (react-native-enriched-markdown 1.2.0 MD4CParser.cpp, also the
// web's wasm build: `MD_FLAG_NOHTMLSPANS`), so a `<` still there shows as written (markdown.tsx parses with
// `html: false`), and drops an HTML block whole (`leaveBlock`: `tryPromoteHtmlBlock` keeps only a `<video src>`, whose
// tag this has already taken out): `dropHtmlBlocks`.
// micromark finds the HTML and the code in the source; a lezer CommonMark parse finds them here (as html.ts does).
import { parser as commonMark } from "@lezer/markdown";
import type { Tree } from "@lezer/common";
import { TextView } from "nsh/base";
import { WITHOUT_HTML } from "./html";

const ATTRIBUTE = String.raw`\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>\x60]+|'[^']*'|"[^"]*"))?`;
const ATTRIBUTES = new RegExp(ATTRIBUTE, "g");
const ENTITY = /&(?:#(?:[xX][\da-fA-F]+|\d+)|[a-zA-Z][a-zA-Z\d]+);/g;
const TAG = String.raw`<(?:[A-Za-z][A-Za-z0-9-]*(?:${ATTRIBUTE})*\s*\/?|\/[A-Za-z][A-Za-z0-9-]*\s*)>`;
const HTML = new RegExp(
  String.raw`(?<!\\)(?:<!--[\s\S]*?-->|<code\b[^>]*>[\s\S]*?<\/code\s*>|<summary\b[^>]*>[\s\S]*?<\/summary\s*>|${TAG})`,
  "gi",
);
const BLOCK_TAGS = new Set([
  "div",
  "p",
  "table",
  "tr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "section",
  "article",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
]);
const EMPHASIS: Readonly<Record<string, string>> = { b: "**", strong: "**", i: "*", em: "*" };

// mdast's `html` nodes (`htmlFlow` and `htmlText`: tags, comments, processing instructions, declarations, CDATA).
const HTML_NODES = new Set(["HTMLBlock", "CommentBlock", "ProcessingInstructionBlock", "HTMLTag", "Comment", "ProcessingInstruction"]);
// mdast's `code` (fenced and indented) and `inlineCode`.
const CODE_NODES = new Set(["FencedCode", "CodeBlock", "InlineCode"]);
const HTML_BLOCKS = new Set(["HTMLBlock", "CommentBlock", "ProcessingInstructionBlock"]);
const MICROMARK_WITHOUT_HTML = commonMark.configure(WITHOUT_HTML);

function ranges(tree: Tree, names: ReadonlySet<string>): { start: number; end: number }[] {
  const found: { start: number; end: number }[] = [];
  tree.iterate({
    enter: (node) => {
      if (!names.has(node.name)) return undefined;
      found.push({ start: node.from, end: node.to });
      return false;
    },
  });
  return found;
}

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

/** Every match of `re` starts inside a fenced range (and there is at least one match). */
function allInsideFences(source: string, re: RegExp): boolean {
  const fences = fencedRanges(source);
  if (fences.length === 0) return false;
  let seen = false;
  for (const m of source.matchAll(re)) {
    seen = true;
    const at = m.index + (m[0].length - 1);
    if (!fences.some(([start, end]) => at >= start && at < end)) return false;
  }
  return seen;
}

/** Convert comment HTML to Markdown while preserving the original spelling of code. */
export function normalizeMarkdownHtml(source: string): string {
  if (!/<(?:!--|\/?[A-Za-z])/.test(source)) return source;
  // Generics etc. inside fenced code are code, never HTML nodes: zero parses.
  if (allInsideFences(source, /<(?:!--|\/?[A-Za-z])/g)) return source;
  const htmlRanges = ranges(commonMark.parse(source), HTML_NODES);
  if (htmlRanges.length === 0) return source;
  // Disable HTML parsing so code inside <details> remains visible to the Markdown parser.
  const codeRanges = ranges(MICROMARK_WITHOUT_HTML.parse(source), CODE_NODES);
  const links: (string | undefined)[] = [];
  let previousTag: { name: string; end: number } | null = null;
  const convert = (raw: string, offset: number): string => {
    if (codeRanges.some(({ start, end }) => offset >= start && offset < end)) return raw;
    if (raw.startsWith("<!--")) return "";
    const summary = /^<summary\b[^>]*>([\s\S]*?)<\/summary\s*>$/i.exec(raw);
    if (summary) {
      const title = normalizeMarkdownHtml(summary[1]!).trim();
      // A summary is one bold paragraph, even when its HTML title uses headings
      // or several block wrappers. Slice AST blocks so inline code stays literal.
      const blocks: string[] = [];
      for (let node = commonMark.parse(title).topNode.firstChild; node; node = node.nextSibling) {
        blocks.push(title.slice(node.from, node.to));
      }
      return `**${blocks.join(" ")}**\n\n`;
    }
    const code = /^<code\b[^>]*>([\s\S]*?)<\/code\s*>$/i.exec(raw);
    if (code) return inlineCode(decodeEntities(code[1]!));
    const closing = raw.startsWith("</");
    const name = /^<\/?([\w-]+)/.exec(raw)?.[1]!.toLowerCase() ?? "";
    // Each gap is inspected once, rather than searching the complete prefix
    // for a preceding tag on every table row or nested block.
    const startsAfterBoundary = previousTag
      ? BLOCK_TAGS.has(previousTag.name) && /^\s*$/.test(source.slice(previousTag.end, offset))
      : /^\s*$/.test(source.slice(0, offset));
    previousTag = { name, end: offset + raw.length };
    // Its own keys only: the source's `EMPHASIS[name]` also finds `Object.prototype`'s, so a `<constructor>` tag there
    // writes the engine's text of `Object` ("function Object() { [native code] }"); here it goes as any other tag.
    if (Object.prototype.hasOwnProperty.call(EMPHASIS, name)) return EMPHASIS[name]!;
    const boundary = layoutBoundary(name, source, raw, offset, closing, startsAfterBoundary);
    if (boundary !== null) return boundary;
    if (name === "a") return markdownAnchor(raw, closing, links);
    if (name === "img" && !closing) {
      const { src, alt = "" } = attributes(raw);
      return src ? `![${alt.replace(/[[\]\\]/g, (character) => `\\${character}`)}](<${markdownUrl(src)}>)` : alt;
    }
    return "";
  };
  let result = "";
  let cursor = 0;
  for (const range of htmlRanges) {
    if (range.start < cursor) continue;
    result += source.slice(cursor, range.start);
    // Inline HTML code has separate opening/closing AST nodes. Convert the pair
    // together so its contents keep backslashes and get a safe backtick delimiter.
    const paired = /^<(code|summary)\b[^>]*>[\s\S]*?<\/\1\s*>/i.exec(source.slice(range.start));
    const end = paired ? Math.max(range.end, range.start + paired[0].length) : range.end;
    result += source.slice(range.start, end).replace(HTML, (raw: string, offset: number) => convert(raw, range.start + offset));
    cursor = end;
  }
  return result + source.slice(cursor);
}

// A line that may open an HTML block once the normalization is done: a `<` after nothing but container marks.
const MAY_OPEN_HTML_BLOCK = /^[ \t>*+\-\d.)]*</m;

/**
 * The text without the HTML blocks MD4C drops (react-native-enriched-markdown MD4CParser.cpp `leaveBlock`): those
 * `normalizeMarkdownHtml` leaves, `<?…?>`, `<!DOCTYPE …>` and `<![CDATA[…]]>` lines. Their lines stay, empty but for
 * a quote's marks (lezer's children of the block), so the quote around one goes on.
 */
export function dropHtmlBlocks(markdown: string): string {
  if (!MAY_OPEN_HTML_BLOCK.test(markdown)) return markdown;
  // A line-start `<` inside fenced code opens no HTML block: zero parses.
  if (allInsideFences(markdown, /^[ \t>*+\-\d.)]*</gm)) return markdown;
  const edits: { start: number; end: number; text: string }[] = [];
  commonMark.parse(markdown).iterate({
    enter: (node) => {
      if (!HTML_BLOCKS.has(node.name)) return undefined;
      let text = "";
      let at = node.from;
      for (let mark = node.node.firstChild; mark; mark = mark.nextSibling) {
        text += markdown.slice(at, mark.from).replace(/[^\n]+/g, "") + markdown.slice(mark.from, mark.to);
        at = mark.to;
      }
      text += markdown.slice(at, node.to).replace(/[^\n]+/g, "");
      edits.push({ start: node.from, end: node.to, text });
      return false;
    },
  });
  if (edits.length === 0) return markdown;
  let result = "";
  let cursor = 0;
  for (const edit of edits) {
    result += markdown.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return result + markdown.slice(cursor);
}

function attributes(tag: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [attribute] of tag.matchAll(ATTRIBUTES)) {
    const [, name, value = ""] = /^\s+([^\s=]+)\s*(?:=\s*([\s\S]*))?$/.exec(attribute)!;
    result[name!.toLowerCase()] ??= decodeEntities(value.replace(/^(["'])([\s\S]*)\1$/, (_whole: string, _quote: string, inner: string) => inner));
  }
  return result;
}

function decodeEntities(value: string): string {
  return value.replace(ENTITY, (entity: string) => decodeString(entity));
}

// micromark-util-decode-string 2.0.1 `decodeString`: character escapes and references.
const CHARACTER_ESCAPE_OR_REFERENCE = /\\([!-/:-@[-`{-~])|&(#(?:\d{1,7}|x[\da-f]{1,6})|[\da-z]{1,31});/gi;

function decodeString(value: string): string {
  return value.replace(CHARACTER_ESCAPE_OR_REFERENCE, (whole: string, escape: string | undefined, reference: string | undefined) => {
    if (escape) return escape;
    const head = reference!.charCodeAt(0);
    if (head === 35) {
      const hex = reference!.charCodeAt(1) === 120 || reference!.charCodeAt(1) === 88;
      return decodeNumericCharacterReference(reference!.slice(hex ? 2 : 1), hex ? 16 : 10);
    }
    return decodeNamedCharacterReference(reference!) ?? whole;
  });
}

// micromark-util-decode-numeric-character-reference 2.0.2: non-characters and control characters become U+FFFD.
function decodeNumericCharacterReference(value: string, base: number): string {
  const code = Number.parseInt(value, base);
  if (
    code < 9 ||
    code === 11 ||
    (code > 13 && code < 32) ||
    (code > 126 && code < 160) ||
    (code > 55_295 && code < 57_344) ||
    (code > 64_975 && code < 65_008) ||
    (code & 65_535) === 65_535 ||
    (code & 65_535) === 65_534 ||
    code > 1_114_111
  ) {
    return "\uFFFD";
  }
  return String.fromCodePoint(code);
}

// decode-named-character-reference 1.3.0 (HTML's named references, character-entities): TextView reads a
// reference in text from the same table, as CommonMark does. Null for a name it does not know.
function decodeNamedCharacterReference(name: string): string | null {
  const reference = `&${name};`;
  const block = TextView.parse(`.${reference}.`, { math: false, alerts: false, html: false, links: false, images: false }).blocks[0];
  if (block?.type !== "paragraph" || block.content.some((inline) => inline.type !== "text")) return null;
  const text = block.content.map((inline) => (inline.type === "text" ? inline.text : "")).join("");
  const decoded = text.slice(1, -1);
  return decoded === reference ? null : decoded;
}

function markdownUrl(url: string): string {
  return url.replace(/[<>\r\n]/g, (character) => encodeURIComponent(character));
}

function inlineCode(content: string): string {
  const runs = content.match(/`+/g) ?? [];
  const marker = "`".repeat(Math.max(0, ...runs.map((run) => run.length)) + 1);
  const padding = content.startsWith("`") || content.endsWith("`") ? " " : "";
  return `${marker}${padding}${content}${padding}${marker}`;
}

function markdownAnchor(raw: string, closing: boolean, links: (string | undefined)[]): string {
  if (closing) {
    const href = links.pop();
    return href === undefined ? "" : `](<${markdownUrl(href)}>)`;
  }
  const { href } = attributes(raw);
  links.push(href);
  return href === undefined ? "" : "[";
}

function blockBoundary(source: string, raw: string, offset: number, closing: boolean, startsAfterBoundary: boolean): string {
  if (closing) {
    const following = source.slice(offset + raw.length);
    if (/^\s*$/.test(following) || following.startsWith("\n\n")) return "";
    const nextClosingTag = /^\s*<\/([\w-]+)/.exec(following);
    if (nextClosingTag && BLOCK_TAGS.has(nextClosingTag[1]!.toLowerCase())) return "";
  } else if (startsAfterBoundary) {
    return "";
  }
  return "\n\n";
}

function layoutBoundary(
  name: string,
  source: string,
  raw: string,
  offset: number,
  closing: boolean,
  startsAfterBoundary: boolean,
): string | null {
  if (name === "br") return closing ? "" : "  \n";
  if (name === "summary") return closing ? "**\n\n" : "**";
  if (name === "details") return (closing ? offset + raw.length === source.length : offset === 0) ? "" : "\n\n";
  if (BLOCK_TAGS.has(name)) return blockBoundary(source, raw, offset, closing, startsAfterBoundary);
  if ((name === "td" || name === "th") && closing) return /^<t[dh]\b/i.test(source.slice(offset + raw.length)) ? " " : "";
  return null;
}