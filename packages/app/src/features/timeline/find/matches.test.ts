// Find in chat over a rendered Markdown document: what counts as a match, in which order matches are numbered and how the
// chosen one is marked.
//   nsh test src/features/timeline/find/matches.test.ts
import { describe, expect, test } from "nsh/test";
import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";
import { codeBlockMark, countDocumentMatches, markDocumentOccurrence, markPlainText, matchRanges } from "./matches";

const text = (value: string): TextViewInline => ({ type: "text", text: value });
const paragraph = (...content: TextViewInline[]): TextViewBlock => ({ type: "paragraph", content });
const doc = (...blocks: TextViewBlock[]) => ({ blocks }) as TextViewDocument;

/** The text of every run that holds a highlight, the highlight in brackets, and the id a code block was marked with. */
function marks(document: TextViewDocument): { lines: string[]; codeIds: string[] } {
  const lines: string[] = [];
  const codeIds: string[] = [];
  const render = (list: readonly TextViewInline[]): string =>
    list
      .map((part) => {
        if (part.type === "highlight") return `[${render(part.content)}]`;
        if (part.type === "text" || part.type === "keyboard") return part.text;
        if (part.type === "code") return part.code;
        if (part.type === "break") return "\n";
        return "content" in part && Array.isArray(part.content) ? render(part.content) : "";
      })
      .join("");
  const inline = (list: readonly TextViewInline[]) => {
    const line = render(list);
    if (line.includes("[")) lines.push(line);
  };
  const block = (b: TextViewBlock) => {
    if ("content" in b && Array.isArray(b.content)) inline(b.content as TextViewInline[]);
    if (b.type === "details") inline(b.summary);
    if (b.type === "codeBlock" && b.id?.startsWith("find-mark:")) codeIds.push(b.id);
    if ("children" in b && Array.isArray(b.children)) b.children.forEach(block);
    if (b.type === "list") b.items.forEach((item) => item.children.forEach(block));
    if (b.type === "table") for (const row of [b.head, ...(b.rows ?? [])]) for (const cell of row) inline(cell.content);
  };
  document.blocks.forEach(block);
  return { lines, codeIds };
}

describe("what matches", () => {
  test("the words of the query in order, whatever the case or the white space between them", () => {
    expect(matchRanges("Retry the retry  loop\nretry", "RETRY")).toEqual([[0, 5], [10, 15], [22, 27]]);
    expect(matchRanges("fetch   the\nitems", "fetch the items")).toEqual([[0, 17]]);
    expect(matchRanges("a.b axb", "a.b")).toEqual([[0, 3]]);
    expect(matchRanges("anything", "   ")).toEqual([]);
    expect(markPlainText("one two three", "two", 0)).toEqual({ before: "one ", mark: "two", after: " three" });
    expect(markPlainText("one two three", "two", 1)).toBeNull();
  });

  test("a match may cross emphasis, a link and a line break, and counts once; a link's address is not text", () => {
    const document = doc(
      paragraph(text("a "), { type: "strong", content: [text("hello")] }, text(" "), { type: "link", url: "https://retry.dev", content: [text("world")] }, { type: "break" }, text("again")),
    );
    expect(countDocumentMatches(document, "hello world")).toBe(1);
    expect(countDocumentMatches(document, "world again")).toBe(1);
    expect(countDocumentMatches(document, "retry")).toBe(0);
    expect(marks(markDocumentOccurrence(document, "hello world", 0).document).lines).toEqual(["a [hello][ ][world]\nagain"]);
    expect(marks(markDocumentOccurrence(document, "again", 0).document).lines).toEqual(["a hello world\n[again]"]);
  });
});

describe("numbering and marking", () => {
  const retry = (value: string) => text(value);
  const document = doc(
    { type: "heading", level: 2, content: [retry("Retry policy")] },
    { type: "blockquote", children: [paragraph(retry("retry once"))] },
    { type: "list", ordered: false, items: [{ children: [paragraph(retry("retry twice"))] }] } as TextViewBlock,
    { type: "table", head: [{ content: [retry("Retry")] }], rows: [[{ content: [retry("retry")] }]] } as TextViewBlock,
    { type: "details", summary: [retry("Retry details")], children: [paragraph(retry("retry inside"))] } as TextViewBlock,
    { type: "custom", children: [paragraph(retry("retry in a custom block"))] } as TextViewBlock,
    { type: "codeBlock", code: "x\nretry()", language: "ts" } as TextViewBlock,
  );

  test("every block kind is searched, in the order it is drawn", () => {
    expect(countDocumentMatches(document, "retry")).toBe(9);
    const seen = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((occurrence) => marks(markDocumentOccurrence(document, "retry", occurrence).document));
    expect(seen.map((mark) => mark.lines)).toEqual([
      ["[Retry] policy"],
      ["[retry] once"],
      ["[retry] twice"],
      ["[Retry]"],
      ["[retry]"],
      ["[Retry] details"],
      ["[retry] inside"],
      ["[retry] in a custom block"],
      [],
    ]);
    expect(seen[8]!.codeIds).toEqual(["find-mark:2:7"]);
  });
});

test("a code block is marked through its id, which the code view reads back", () => {
  const document = doc(paragraph(text("retry")), { type: "codeBlock", code: "x\nretry()", language: "ts" } as TextViewBlock);
  const marked = markDocumentOccurrence(document, "retry", 1);
  expect(marked.count).toBe(2);
  expect(marks(marked.document)).toEqual({ lines: [], codeIds: ["find-mark:2:7"] });
  expect(codeBlockMark("find-mark:2:7")).toEqual({ start: 2, end: 7 });
  expect(codeBlockMark("other")).toBeNull();
  expect(codeBlockMark(undefined)).toBeNull();
  expect(codeBlockMark("find-mark:x:7")).toBeNull();
});

test("only the chosen occurrence is marked; a blank query or an occurrence past the end marks nothing", () => {
  const document = doc(paragraph(text("retry, retry, retry")));
  expect(marks(markDocumentOccurrence(document, "retry", 1).document).lines).toEqual(["retry, [retry], retry"]);
  expect(markDocumentOccurrence(document, "retry", 9)).toEqual({ document, count: 3 });
  expect(markDocumentOccurrence(document, " ", 0)).toEqual({ document, count: 0 });
  expect(countDocumentMatches(document, "")).toBe(0);
});

test("a mark in a closed disclosure's content opens it; one in its summary or elsewhere leaves it closed", () => {
  const details: TextViewBlock = { type: "details", summary: [text("retry summary")], children: [paragraph(text("retry body"))] };
  const document = doc(details, paragraph(text("retry after")));
  const opened = (occurrence: number) => (markDocumentOccurrence(document, "retry", occurrence).document.blocks[0] as { open?: boolean }).open;
  expect([0, 1, 2].map(opened)).toEqual([undefined, true, undefined]);
});
