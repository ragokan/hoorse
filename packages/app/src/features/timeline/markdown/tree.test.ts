// The structure-sharing walk the Markdown post-passes use: a block, list or document nothing changed in is the same object.
//   nsh test src/features/timeline/markdown/tree.test.ts
import { describe, expect, test } from "nsh/test";
import type { TextViewBlock, TextViewDocument } from "nsh/base";
import { mapChildBlocks, mapDocumentBlocks, mapEach } from "./tree";

const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] }) as unknown as TextViewBlock;
const text = (block: TextViewBlock) => ((block as { content: { text: string }[] }).content[0]!.text);
// A pass that upper-cases the paragraphs named "x" and leaves everything else alone.
const shout = (list: TextViewBlock[]): TextViewBlock[] => mapEach(list, (block) => (block.type === "paragraph" && text(block) === "x" ? para("X") : mapChildBlocks(block, shout)));
const quote = (...children: TextViewBlock[]) => ({ type: "blockquote", children }) as unknown as TextViewBlock;
const details = (...children: TextViewBlock[]) => ({ type: "details", summary: [], children }) as unknown as TextViewBlock;
const list = (...items: TextViewBlock[][]) => ({ type: "list", items: items.map((children) => ({ children })) }) as unknown as TextViewBlock;
const custom = (children?: TextViewBlock[]) => ({ type: "custom", name: "n", ...(children ? { children } : {}) }) as unknown as TextViewBlock;

describe("mapEach", () => {
  test("is the same array while no item changes, and a new one with the others kept once one does", () => {
    const items = [{ n: 1 }, { n: 2 }, { n: 3 }];
    expect(mapEach(items, (item) => item)).toBe(items);
    const out = mapEach(items, (item) => (item.n === 2 ? { n: 20 } : item));
    expect(out).not.toBe(items);
    expect(out).toEqual([{ n: 1 }, { n: 20 }, { n: 3 }]);
    expect(out[0]).toBe(items[0]);
    expect(out[2]).toBe(items[2]);
  });
});

describe("mapChildBlocks", () => {
  test("reaches the children of a quote, details, list items and a custom node, and rebuilds only the path to a change", () => {
    const keep = para("keep");
    const inQuote = quote(keep, para("x"));
    const inDetails = details(para("x"));
    const inList = list([para("a")], [para("x")]);
    const inCustom = custom([para("x")]);
    for (const block of [inQuote, inDetails, inList, inCustom]) {
      const out = shout([block])[0]!;
      expect(out).not.toBe(block);
      expect(JSON.stringify(out)).toContain('"X"');
      expect(JSON.stringify(out)).not.toContain('"x"');
    }
    const out = shout([inQuote])[0] as unknown as { children: TextViewBlock[] };
    expect(out.children[0]).toBe(keep);
    const outList = shout([inList])[0] as unknown as { items: { children: TextViewBlock[] }[] };
    expect(outList.items[0]).toBe((inList as unknown as { items: unknown[] }).items[0]);
  });

  test("returns the block itself when nothing under it changes, and for blocks without children", () => {
    for (const block of [quote(para("a")), details(para("a")), list([para("a")]), custom([para("a")]), custom(), para("x-free")]) {
      expect(mapChildBlocks(block, shout)).toBe(block);
    }
  });
});

describe("mapDocumentBlocks", () => {
  const document = (blocks: TextViewBlock[], footnotes?: { label: string; children: TextViewBlock[] }[]) => ({ blocks, ...(footnotes ? { footnotes } : {}) }) as unknown as TextViewDocument;

  test("is the same document when nothing changes, with or without footnotes", () => {
    const plain = document([para("a")]);
    const noted = document([para("a")], [{ label: "1", children: [para("b")] }]);
    expect(mapDocumentBlocks(plain, shout)).toBe(plain);
    expect(mapDocumentBlocks(noted, shout)).toBe(noted);
  });

  test("maps the blocks and the footnotes' blocks, each alone when only it changes", () => {
    const base = document([para("a")], [{ label: "1", children: [para("x")] }]);
    const noteChanged = mapDocumentBlocks(base, shout);
    expect(noteChanged.blocks).toBe(base.blocks);
    expect(text(noteChanged.footnotes![0]!.children[0]!)).toBe("X");
    const blockChanged = mapDocumentBlocks(document([para("x")], [{ label: "1", children: [para("b")] }]), shout);
    expect(text(blockChanged.blocks[0]!)).toBe("X");
    expect(blockChanged.footnotes![0]!.children.map(text)).toEqual(["b"]);
    expect("footnotes" in mapDocumentBlocks(document([para("x")]), shout)).toBe(false);
  });
});
