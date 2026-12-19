// Inline code's weight by where it sits: code draws at the code weight, but inside a heading, bold text or a table
// header it draws the code face's bold (600), while the text around it draws bold (550) in headings and table headers and
// semibold (500) in bold text.
// The native engine takes a bold face there of its own (react-native-enriched-markdown: CodeRenderer.m takes a bold face where
// the block's font is bold, StrongRenderer.m bolds the code in its run, CodeSpan.kt keeps a bold run's bold, table headers are
// bold), heavier than 600. TextView styles every inline code span alike (its `code` part), so code in those places becomes a
// `keyboard` node, which the timeline draws as inline code at the bold weight, set in its part style (markdown.tsx
// `partClasses`/`partStyles`), so the web and the native engines agree.
// A reply's own `<kbd>` keys draw the same way.
import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";
import { mapChildBlocks, mapDocumentBlocks, mapEach } from "./tree";

// A heading (ATX or setext), bold text (`**`, `__`), a table (a `|`), or their HTML (`<h2>`, `<b>`, `<strong>`,
// `<dt>`, `<th>`, `<summary>`). Loose: a false hit costs a parse.
const BOLD_CONTEXT = /#|^[ \t>]*(?:=+|-+)[ \t]*$|\*\*|__|\||<(?:h[1-6]|b|strong|dt|th|summary)\b/im;

/** Whether the text may have inline code in a heading, bold text or a table header (the cheap test before a parse). */
export function mayRestyleInlineCode(source: string): boolean {
  return source.includes("`") && BOLD_CONTEXT.test(source);
}

function inlines(list: TextViewInline[], bold: boolean): TextViewInline[] {
  let changed = false;
  const out = list.map((inline): TextViewInline => {
    if (inline.type === "code") {
      if (!bold) return inline;
      changed = true;
      return { type: "keyboard", text: inline.code };
    }
    if (inline.type !== "custom" && "content" in inline && Array.isArray(inline.content)) {
      const content = inlines(inline.content, bold || inline.type === "strong");
      if (content === inline.content) return inline;
      changed = true;
      return { ...inline, content } as TextViewInline;
    }
    return inline;
  });
  return changed ? out : list;
}

const weightedBlocks = new WeakMap<TextViewBlock, TextViewBlock>();

const blocks = (list: TextViewBlock[]) =>
  mapEach(list, (block) => {
    let next = weightedBlocks.get(block);
    if (!next) {
      next = blockWithWeights(block);
      weightedBlocks.set(block, next);
    }
    return next;
  });

function blockWithWeights(block: TextViewBlock): TextViewBlock {
  switch (block.type) {
    case "paragraph": {
      const content = inlines(block.content, false);
      return content === block.content ? block : { ...block, content };
    }
    case "heading": {
      const content = inlines(block.content, true);
      return content === block.content ? block : { ...block, content };
    }
    case "details": {
      // A summary draws as strong text (markdown.tsx `summary`).
      const summary = inlines(block.summary, true);
      const opened = mapChildBlocks(block, blocks);
      return summary === block.summary ? opened : { ...opened, summary };
    }
    case "table": {
      let changed = false;
      const cell = <T extends { content: TextViewInline[] }>(value: T, bold: boolean): T => {
        const content = inlines(value.content, bold);
        if (content === value.content) return value;
        changed = true;
        return { ...value, content };
      };
      const head = block.head.map((value) => cell(value, true));
      const rows = block.rows?.map((row) => row.map((value) => cell(value, false)));
      return changed ? { ...block, head, ...(rows ? { rows } : {}) } : block;
    }
    case "custom": {
      const content = block.content && inlines(block.content, false);
      const opened = mapChildBlocks(block, blocks);
      return content === block.content ? opened : { ...opened, content };
    }
    default:
      return mapChildBlocks(block, blocks);
  }
}

/** The document with each inline code in a heading, bold text or a table header as a `keyboard` node. */
export function restyleInlineCode(document: TextViewDocument): TextViewDocument {
  return mapDocumentBlocks(document, blocks);
}