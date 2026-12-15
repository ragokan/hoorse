// Rich clipboard content: the Markdown as plain text and micromark's HTML of it, behind a
// `<meta charset="utf-8">` (both flavors where the clipboard takes HTML, plain text otherwise).
// The source renders with micromark: CommonMark with GFM tables, `~~strikethrough~~` (a single
// `~` stays text) and autolink literals (`www.`, `https://`, emails; a bare `README.md` is no link), raw HTML as text,
// no typographer, every link scheme kept but the blocked ones. NSH has no micromark: TextView parses the Markdown
// (HTML, alerts and formulas off) and this writes the parsed document as micromark would.
import { Clipboard } from "nsh";
import { TextView, type TextViewBlock, type TextViewDocument, type TextViewInline } from "nsh/base";
import { Autolink, parser as commonMark, type MarkdownConfig } from "@lezer/markdown";

export interface MarkdownClipboardContent {
  plainText: string;
  html: string;
}

// rich-clipboard.ts: scripts and data documents lose their target. Folder file links and inline images keep theirs.
const BLOCKED_SCHEME = /^(?:javascript|vbscript|file|data):/i;
const ALLOWED_TARGET = /^(?:file:\/\/|data:image\/(?:gif|png|jpeg|webp);)/i;

function isBlocked(url: string): boolean {
  return BLOCKED_SCHEME.test(url) && !ALLOWED_TARGET.test(url);
}

/** micromark-util-encode `encode`. */
function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const ASCII_ALPHANUMERIC = /[\dA-Za-z]/;

/**
 * micromark-util-sanitize-uri `normalizeUri`, verbatim: percent-encodes what a URL may not hold as is (spaces,
 * non-ASCII), keeping `%XX` escapes already there.
 */
function normalizeUri(value: string): string {
  const result: string[] = [];
  let index = -1;
  let start = 0;
  let skip = 0;
  while (++index < value.length) {
    const code = value.charCodeAt(index);
    let replace = "";
    // A correct percent encoded value.
    if (code === 37 && ASCII_ALPHANUMERIC.test(value.charAt(index + 1)) && ASCII_ALPHANUMERIC.test(value.charAt(index + 2))) {
      skip = 2;
    }
    // ASCII.
    else if (code < 128) {
      if (!/[!#$&-;=?-Z_a-z~]/.test(String.fromCharCode(code))) replace = String.fromCharCode(code);
    }
    // Astral.
    else if (code > 55_295 && code < 57_344) {
      const next = value.charCodeAt(index + 1);
      // A correct surrogate pair.
      if (code < 56_320 && next > 56_319 && next < 57_344) {
        replace = String.fromCharCode(code, next);
        skip = 1;
      }
      // Lone surrogate.
      else replace = "\uFFFD";
    }
    // Unicode.
    else replace = String.fromCharCode(code);
    if (replace) {
      result.push(value.slice(start, index), encodeURIComponent(replace));
      start = index + skip + 1;
      replace = "";
    }
    if (skip) {
      index += skip;
      skip = 0;
    }
  }
  return result.join("") + value.slice(start);
}

/** A link or image target as micromark writes it (`allowDangerousProtocol`: no scheme is dropped there). */
function uri(url: string): string {
  return escapeHtml(normalizeUri(url));
}

function inlineHtml(inlines: readonly TextViewInline[]): string {
  let out = "";
  for (const inline of inlines) {
    switch (inline.type) {
      case "text":
        out += escapeHtml(inline.text);
        break;
      case "strong":
        out += `<strong>${inlineHtml(inline.content)}</strong>`;
        break;
      case "emphasis":
        out += `<em>${inlineHtml(inline.content)}</em>`;
        break;
      case "strikethrough":
        out += `<del>${inlineHtml(inline.content)}</del>`;
        break;
      // Only HTML makes these, and HTML is read as text here: their content, should one come.
      case "underline":
      case "highlight":
      case "superscript":
      case "subscript":
      case "small":
      case "textStyle":
        out += inlineHtml(inline.content);
        break;
      case "keyboard":
        out += escapeHtml(inline.text);
        break;
      case "code":
        out += `<code>${escapeHtml(inline.code)}</code>`;
        break;
      case "link": {
        const href = uri(inline.url);
        // A blocked link pastes as its label.
        out += isBlocked(href)
          ? inlineHtml(inline.content)
          : `<a href="${href}"${inline.title ? ` title="${escapeHtml(inline.title)}"` : ""}>${inlineHtml(inline.content)}</a>`;
        break;
      }
      case "image": {
        const src = uri(inline.src);
        out += `<img src="${isBlocked(src) ? "" : src}" alt="${escapeHtml(inline.alt ?? "")}"${inline.title ? ` title="${escapeHtml(inline.title)}"` : ""} />`;
        break;
      }
      case "break":
        out += "<br />\n";
        break;
      case "math":
        out += escapeHtml(inline.tex);
        break;
      // CommonMark has no footnotes: a reference is its text.
      case "footnoteReference":
        out += escapeHtml(`[^${inline.label}]`);
        break;
      case "custom":
        out += escapeHtml(inline.text ?? "");
        break;
    }
  }
  return out;
}

/** A list item's blocks: a tight list's paragraphs lose their `<p>`, as micromark writes them. */
function itemHtml(blocks: readonly TextViewBlock[], tight: boolean, task: string): string {
  if (!blocks.length) return task;
  const parts = blocks.map((block, index) => {
    const marker = index === 0 ? task : "";
    if (block.type !== "paragraph") return marker + blockHtml(block);
    return tight ? marker + inlineHtml(block.content) : `<p>${marker}${inlineHtml(block.content)}</p>`;
  });
  const bare = (block: TextViewBlock) => tight && block.type === "paragraph";
  return `${bare(blocks[0]!) ? "" : "\n"}${parts.join("\n")}${bare(blocks.at(-1)!) ? "" : "\n"}`;
}

function alignAttribute(align: string | undefined): string {
  return align === "left" || align === "center" || align === "right" ? ` align="${align}"` : "";
}

function blockHtml(block: TextViewBlock): string {
  switch (block.type) {
    case "paragraph":
      return `<p>${inlineHtml(block.content)}</p>`;
    case "heading":
      return `<h${block.level}>${inlineHtml(block.content)}</h${block.level}>`;
    case "blockquote":
      return block.children.length ? `<blockquote>\n${blocksHtml(block.children)}\n</blockquote>` : "<blockquote>\n</blockquote>";
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      const start = block.ordered && block.start !== undefined && block.start !== 1 ? ` start="${block.start}"` : "";
      // CommonMark has no task items: the box is text.
      const items = block.items.map((item) => {
        const task = item.checked === undefined ? "" : item.checked ? "[x] " : "[ ] ";
        return `<li>${itemHtml(item.children, !block.loose, task)}</li>`;
      });
      return `<${tag}${start}>\n${items.join("\n")}\n</${tag}>`;
    }
    case "codeBlock": {
      const language = block.language?.trim().split(/\s/)[0];
      const className = language ? ` class="language-${escapeHtml(language)}"` : "";
      return `<pre><code${className}>${block.code ? `${escapeHtml(block.code)}\n` : ""}</code></pre>`;
    }
    case "table": {
      const align = block.align ?? [];
      const columns = block.head.length;
      const row = (cells: readonly { content: TextViewInline[] }[], tag: "th" | "td") =>
        `<tr>\n${Array.from({ length: columns }, (_, index) => `<${tag}${alignAttribute(align[index])}>${inlineHtml(cells[index]?.content ?? [])}</${tag}>`).join("\n")}\n</tr>`;
      const rows = (block.rows ?? []).map((cells) => row(cells, "td"));
      return `<table>\n<thead>\n${row(block.head, "th")}\n</thead>${rows.length ? `\n<tbody>\n${rows.join("\n")}\n</tbody>` : ""}\n</table>`;
    }
    case "rule":
      return "<hr />";
    case "details":
      return `<p>${inlineHtml(block.summary)}</p>${block.children.length ? `\n${blocksHtml(block.children)}` : ""}`;
    case "math":
      return `<p>${escapeHtml(block.tex)}</p>`;
    case "custom":
      return block.children ? blocksHtml(block.children) : block.text ? `<p>${escapeHtml(block.text)}</p>` : "";
    default:
      return "";
  }
}

function blocksHtml(blocks: readonly TextViewBlock[]): string {
  return blocks.map(blockHtml).filter(Boolean).join("\n");
}

/** A parsed document as micromark's HTML: its blocks, then its footnotes as the text they are without footnotes. */
export function documentToHtml(document: TextViewDocument): string {
  const footnotes = (document.footnotes ?? []).map(({ label, children }) => {
    const [first, ...rest] = children;
    const definition = `[^${escapeHtml(label)}]: `;
    const lead = first?.type === "paragraph" ? `<p>${definition}${inlineHtml(first.content)}</p>` : `<p>${definition}</p>${first ? `\n${blockHtml(first)}` : ""}`;
    return rest.length ? `${lead}\n${blocksHtml(rest)}` : lead;
  });
  return [blocksHtml(document.blocks), ...footnotes].filter(Boolean).join("\n");
}

// Where TextView reads the Markdown otherwise than micromark here, the source text is first made to read alike:
// - TextView strikes a text between single tildes; micromark (`singleTilde: false`) leaves it as text. A lone `~` stands
//   in as a private-use character while TextView parses, then turns back.
// - micromark reads raw HTML as text (`htmlFlow` and `htmlText` off), so a line that opens an HTML block is a paragraph
//   whose Markdown still counts; TextView (`html: false`) keeps such a block's lines as they are. Each `<` is escaped.
// Neither applies in code, link targets and titles, URLs or `<https://…>` autolinks, which a lezer CommonMark parse
// (HTML off, as micromark's) finds.
const TILDE_STANDIN = "\uE000";
// CommonMark's autolink: a scheme of 2 to 32 characters, then no space, control or angle bracket; or an email.
const ANGLE_AUTOLINK =
  /^(?:[a-z][a-z\d+.-]{1,31}:[^\s<>\x00-\x1f]*|[\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)*)>/i;
/** micromark with raw HTML off (`htmlFlow`, `htmlText`) as lezer reads it (also normalize-html.ts's code). */
export const WITHOUT_HTML: MarkdownConfig = {
  // micromark's autolink (`<scheme:…>`, `<a@b.c>`) stays when raw HTML goes; lezer reads both in `HTMLTag`.
  defineNodes: ["AngleAutolink"],
  parseInline: [
    {
      name: "AngleAutolink",
      parse(cx, next, pos) {
        if (next !== 60) return -1;
        const match = ANGLE_AUTOLINK.exec(cx.slice(pos + 1, cx.end));
        return match ? cx.addElement(cx.elt("AngleAutolink", pos, pos + 1 + match[0].length)) : -1;
      },
    },
  ],
  remove: ["HTMLBlock", "HTMLTag"],
};
const MICROMARK_SYNTAX = commonMark.configure([Autolink, WITHOUT_HTML]);
const LITERAL_NODES = new Set(["InlineCode", "FencedCode", "CodeBlock", "URL", "LinkTitle", "AngleAutolink"]);
const REREAD = /(?<!~)~(?!~)|</g;

function asMicromarkReads(markdown: string): string {
  if (!/(?<!~)~(?!~)|</.test(markdown) || markdown.includes(TILDE_STANDIN)) return markdown;
  const literal: [number, number][] = [];
  MICROMARK_SYNTAX.parse(markdown).iterate({
    enter: (node) => {
      if (!LITERAL_NODES.has(node.name)) return undefined;
      literal.push([node.from, node.to]);
      return false;
    },
  });
  return markdown.replace(REREAD, (char: string, at: number) => {
    if (literal.some(([from, to]) => at >= from && at < to)) return char;
    // An escaped one is text either way.
    if (markdown.slice(0, at).match(/\\*$/)![0].length % 2) return char;
    return char === "~" ? TILDE_STANDIN : "\\<";
  });
}

function parse(markdown: string): TextViewDocument {
  const source = asMicromarkReads(markdown);
  const document = TextView.parse(source, { math: false, alerts: false, html: false });
  return source.includes(TILDE_STANDIN) ? (JSON.parse(JSON.stringify(document).replaceAll(TILDE_STANDIN, "~")) as TextViewDocument) : document;
}

/** The Markdown as plain text and as HTML (`createMarkdownClipboardContent`). */
export function createMarkdownClipboardContent(markdown: string): MarkdownClipboardContent {
  return {
    plainText: markdown,
    html: `<meta charset="utf-8">${documentToHtml(parse(markdown))}`,
  };
}

/** Writes both flavors; plain text alone where the clipboard refuses the item. Rejects when nothing was written. */
export async function writeClipboardContent(content: MarkdownClipboardContent): Promise<void> {
  try {
    const result = await Clipboard.write({ text: content.plainText, html: content.html });
    if (result !== "failed") return;
  } catch {
    // Fall through to the plain-text path, as the source does when a rich write is refused.
  }
  const result = await Clipboard.writeText(content.plainText);
  if (result === "failed") throw new Error("The clipboard refused the text.");
}

/** `writeMarkdownToRichClipboard`: a reply as plain Markdown and as HTML. */
export function writeMarkdownToRichClipboard(markdown: string): Promise<void> {
  return writeClipboardContent(createMarkdownClipboardContent(markdown));
}