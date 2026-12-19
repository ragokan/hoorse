// Matching for Find in chat (`findRenderedMatches`: the query's words joined by `\\s+`, case-insensitive, inside
// one block's text; `searchableBlocks`: paragraphs, headings, cells and code, not image labels or link
// destinations). The parsed TextView document is what renders, so counting and marking walk it in render order.
import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";
import { mapChildBlocks } from "../markdown/tree";

/** The query as matched in the timeline, or null for a blank query. */
export function findPattern(query: string): RegExp | null {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  return new RegExp(words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"), "giu");
}

/** Where the query occurs in `text`, as [start, end) offsets. */
export function matchRanges(text: string, query: string): [number, number][] {
  const pattern = findPattern(query);
  if (!pattern) return [];
  const ranges: [number, number][] = [];
  for (const match of text.matchAll(pattern)) {
    if (!match[0].length) continue;
    ranges.push([match.index!, match.index! + match[0].length]);
  }
  return ranges;
}

// ---- inline text ----

/** The characters an inline sequence renders, as a find reads them (breaks are line breaks). */
function inlineText(inlines: readonly TextViewInline[]): string {
  let text = "";
  for (const inline of inlines) {
    switch (inline.type) {
      case "text":
      case "keyboard":
        text += inline.text;
        break;
      case "code":
        text += inline.code;
        break;
      case "break":
        text += "\n";
        break;
      case "strong":
      case "emphasis":
      case "strikethrough":
      case "underline":
      case "superscript":
      case "subscript":
      case "small":
      case "highlight":
      case "textStyle":
      case "link":
        text += inlineText(inline.content);
        break;
      default:
        break;
    }
  }
  return text;
}

/**
 * `inlines` with the characters [start, end) of their text wrapped in `highlight` parts. Code and keys
 * split into pieces around the mark.
 */
function markInlines(inlines: readonly TextViewInline[], start: number, end: number): TextViewInline[] {
  let offset = 0;
  const visit = (list: readonly TextViewInline[]): TextViewInline[] => {
    const out: TextViewInline[] = [];
    for (const inline of list) {
      if (inline.type === "text" || inline.type === "code" || inline.type === "keyboard") {
        const value = inline.type === "code" ? inline.code : inline.text;
        const from = offset;
        offset += value.length;
        const a = Math.max(start, from) - from;
        const b = Math.min(end, offset) - from;
        if (b <= a) {
          out.push(inline);
          continue;
        }
        const piece = (text: string): TextViewInline =>
          inline.type === "code" ? { type: "code", code: text } : inline.type === "keyboard" ? { type: "keyboard", text } : { type: "text", text };
        if (a > 0) out.push(piece(value.slice(0, a)));
        out.push({ type: "highlight", content: [piece(value.slice(a, b))] });
        if (b < value.length) out.push(piece(value.slice(b)));
        continue;
      }
      if (inline.type === "break") {
        offset += 1;
        out.push(inline);
        continue;
      }
      if ("content" in inline && Array.isArray(inline.content) && inline.type !== "custom") {
        out.push({ ...inline, content: visit(inline.content) } as TextViewInline);
        continue;
      }
      out.push(inline);
    }
    return out;
  };
  return visit(inlines);
}

// ---- documents ----

/** A code block's mark rides on its `id` (`find-mark:<start>:<end>`) to the port's own code block. */
export const CODE_MARK_PREFIX = "find-mark:";

export function codeBlockMark(id: string | undefined): { start: number; end: number } | null {
  if (!id?.startsWith(CODE_MARK_PREFIX)) return null;
  const [start, end] = id.slice(CODE_MARK_PREFIX.length).split(":").map(Number);
  return Number.isFinite(start) && Number.isFinite(end) ? { start: start!, end: end! } : null;
}

interface Walk {
  query: string;
  /** The occurrence to mark (-1: none). */
  target: number;
  count: number;
}

function markGroup(walk: Walk, text: string, mark: (start: number, end: number) => void) {
  for (const [start, end] of matchRanges(text, walk.query)) {
    if (walk.count === walk.target) mark(start, end);
    walk.count += 1;
  }
}

function walkInlines(walk: Walk, inlines: TextViewInline[]): TextViewInline[] {
  let result = inlines;
  markGroup(walk, inlineText(inlines), (start, end) => (result = markInlines(inlines, start, end)));
  return result;
}

function walkBlocks(walk: Walk, blocks: readonly TextViewBlock[]): TextViewBlock[] {
  return blocks.map((block) => walkBlock(walk, block));
}

function walkBlock(walk: Walk, block: TextViewBlock): TextViewBlock {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return { ...block, content: walkInlines(walk, block.content) };
    case "details": {
      const summary = walkInlines(walk, block.summary);
      const before = walk.count;
      const opened = { ...mapChildBlocks(block, (children) => walkBlocks(walk, children)), summary };
      // Find's mark in a closed disclosure's content opens it, so the mark shows.
      return walk.target >= before && walk.target < walk.count ? { ...opened, open: true } : opened;
    }
    case "codeBlock": {
      let id = block.id;
      markGroup(walk, block.code, (start, end) => (id = `${CODE_MARK_PREFIX}${start}:${end}`));
      return id === block.id ? block : { ...block, id };
    }
    case "table": {
      const head = block.head.map((cell) => ({ ...cell, content: walkInlines(walk, cell.content) }));
      const rows = block.rows?.map((row) => row.map((cell) => ({ ...cell, content: walkInlines(walk, cell.content) })));
      return { ...block, head, ...(rows ? { rows } : {}) };
    }
    default:
      return mapChildBlocks(block, (children) => walkBlocks(walk, children));
  }
}

/** How often the query occurs in the document's rendered text. */
export function countDocumentMatches(document: TextViewDocument, query: string): number {
  if (!findPattern(query)) return 0;
  const walk: Walk = { query, target: -1, count: 0 };
  walkBlocks(walk, document.blocks);
  return walk.count;
}

/** The document with occurrence `occurrence` (0-based) highlighted, and the document's count. */
export function markDocumentOccurrence(
  document: TextViewDocument,
  query: string,
  occurrence: number,
): { document: TextViewDocument; count: number } {
  if (!findPattern(query)) return { document, count: 0 };
  const walk: Walk = { query, target: occurrence, count: 0 };
  const blocks = walkBlocks(walk, document.blocks);
  return { document: { ...document, blocks }, count: walk.count };
}

/** A plain text cut around occurrence `occurrence`: the pieces and which one is the mark. */
export function markPlainText(text: string, query: string, occurrence: number): { before: string; mark: string; after: string } | null {
  const range = matchRanges(text, query)[occurrence];
  if (!range) return null;
  return { before: text.slice(0, range[0]), mark: text.slice(range[0], range[1]), after: text.slice(range[1]) };
}
