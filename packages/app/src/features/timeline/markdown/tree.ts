// The walk the Markdown post-passes share (code-weight, code-block, file-links, source): they rebuild only the blocks they
// change, so an untouched block, list or document keeps its identity and with it the memo keyed by it.
import type { TextViewBlock, TextViewDocument } from "nsh/base";

/** `list` with `map` applied to each item, or `list` itself when no item changed. */
export function mapEach<T>(list: readonly T[], map: (item: T) => T): T[] {
  let changed = false;
  const out = list.map((item) => {
    const next = map(item);
    if (next !== item) changed = true;
    return next;
  });
  return changed ? out : (list as T[]);
}

/** The block with `map` applied to each list of child blocks it holds (quote, details, list items, custom children). */
export function mapChildBlocks<B extends TextViewBlock>(block: B, map: (blocks: TextViewBlock[]) => TextViewBlock[]): B {
  const node: TextViewBlock = block;
  switch (node.type) {
    case "blockquote":
    case "details": {
      const children = map(node.children);
      return (children === node.children ? block : { ...node, children }) as B;
    }
    case "list": {
      const items = mapEach(node.items, (item) => {
        const children = map(item.children);
        return children === item.children ? item : { ...item, children };
      });
      return (items === node.items ? block : { ...node, items }) as B;
    }
    case "custom": {
      const children = node.children && map(node.children);
      return (children === node.children ? block : { ...node, children }) as B;
    }
    default:
      return block;
  }
}

/** The document with `map` applied to its blocks and to its footnotes' blocks. */
export function mapDocumentBlocks(document: TextViewDocument, map: (blocks: TextViewBlock[]) => TextViewBlock[]): TextViewDocument {
  const blocks = map(document.blocks);
  const footnotes = document.footnotes && mapEach(document.footnotes, (footnote) => {
    const children = map(footnote.children);
    return children === footnote.children ? footnote : { ...footnote, children };
  });
  if (blocks === document.blocks && footnotes === document.footnotes) return document;
  return { ...document, blocks, ...(footnotes ? { footnotes } : {}) };
}
