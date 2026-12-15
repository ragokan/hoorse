// Source adaptation for the timeline's Markdown (components/markdown/renderer.tsx, source.ts,
// link-target.ts), reduced to what NSH's TextView needs.
import type { TextViewBlock, TextViewDocument } from "nsh/base";

// Schemes a Markdown link may carry. `file:` is a folder file link the file-link resolver opens.
const LINK_SCHEMES = new Set(["http", "https", "mailto", "file"]);
const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/;
const DRIVE_PATH = /^[A-Za-z]:[\\/]/;
const FILE_LINE_TARGET = /^[^\s:/\\]+:\d+(?::\d+)?(?:-\d+(?::\d+)?)?$/;

function withoutLeadingSpace(value: string): string {
  let start = 0;
  while (start < value.length && (value.charCodeAt(start) <= 0x20 || /\s/.test(value[start]!))) start += 1;
  return value.slice(start);
}

/** True when a link target names a scheme other than http, https, mailto and file (`javascript:`, `data:`). */
export function isBlockedLinkTarget(url: string): boolean {
  const target = withoutLeadingSpace(url.replace(/[\t\n\r]/g, ""));
  const scheme = SCHEME.exec(target)?.[1];
  if (scheme === undefined || LINK_SCHEMES.has(scheme.toLowerCase())) return false;
  return !DRIVE_PATH.test(target) && !FILE_LINE_TARGET.test(target);
}

export type LinkTarget = { kind: "web"; url: string } | { kind: "file"; path: string } | { kind: "anchor" } | { kind: "blocked" };

function inlineText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const value = node as { type?: string; text?: unknown; code?: unknown; content?: unknown };
  if (typeof value.text === "string") return value.text;
  if (typeof value.code === "string") return value.code;
  return Array.isArray(value.content) ? value.content.map(inlineText).join("") : "";
}

function collectLinkLabels(node: unknown, url: string, labels: string[]) {
  if (Array.isArray(node)) {
    for (const child of node) collectLinkLabels(child, url, labels);
    return;
  }
  if (!node || typeof node !== "object") return;
  const value = node as { type?: string; url?: unknown };
  if (value.type === "link" && value.url === url) labels.push(inlineText(node));
  for (const child of Object.values(node)) if (child && typeof child === "object") collectLinkLabels(child, url, labels);
}

/**
 * Native asks before a web link opens unless every link to it shows its own URL
 * (link-target.ts `shouldConfirmExternalLink`): a label that differs from the target, or a target
 * the document never shows as a link, asks. A bare URL the text links shows itself and opens.
 */
export function shouldConfirmExternalLink(document: TextViewDocument, url: string): boolean {
  const labels: string[] = [];
  collectLinkLabels(document.blocks, url, labels);
  return labels.length === 0 || labels.some((label) => label !== url);
}

/** What a pressed link opens: a web page, a file of the session's folder, or nothing. */
export function classifyLinkTarget(url: string): LinkTarget {
  if (isBlockedLinkTarget(url)) return { kind: "blocked" };
  if (url.startsWith("#")) return { kind: "anchor" };
  if (/^(https?|mailto):/i.test(url)) return { kind: "web", url };
  return { kind: "file", path: url.replace(/^file:\/\//i, "") };
}

const QUOTE_LINE = /^ {0,3}>/m;

/** Whether the text has a quote, which the port draws itself (custom nodes). */
export function hasQuoteBlocks(markdown: string): boolean {
  return QUOTE_LINE.test(markdown);
}

const quoteBlocks = new WeakMap<TextViewBlock, TextViewBlock>();

function transformBlock(block: TextViewBlock): TextViewBlock {
  const cached = quoteBlocks.get(block);
  if (cached) return cached;
  const transformed = transformQuote(block);
  quoteBlocks.set(block, transformed);
  return transformed;
}

function transformQuote(block: TextViewBlock): TextViewBlock {
  switch (block.type) {
    case "blockquote":
      // An alert stays TextView's blockquote: its alert parts draw the box, glyph and title (markdown.tsx `partClasses`).
      if (block.alert) return { ...block, children: block.children.map(transformBlock) };
      return { type: "custom", name: "quote", attributes: {}, children: block.children.map(transformBlock) };
    case "list":
      return { ...block, items: block.items.map((item) => ({ ...item, children: item.children.map(transformBlock) })) };
    case "details":
      return { ...block, children: block.children.map(transformBlock) };
    default:
      return block;
  }
}

/**
 * Quotes become custom nodes: the source's quote has a copy button (quote-block.web.tsx), which the
 * TextView's own blockquote does not draw. An alert stays a blockquote: TextView draws its icon and title.
 */
export function withQuoteNodes(document: TextViewDocument): TextViewDocument {
  return { ...document, blocks: document.blocks.map(transformBlock) };
}