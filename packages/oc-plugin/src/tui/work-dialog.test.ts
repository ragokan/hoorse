import { expect, test } from "bun:test";
import { needDialogLines, relativeAge, wrapText, DIALOG_CONTENT_WIDTH } from "./work-dialog";
import { needDialogNode, type DialogColors, type DialogDom } from "./work-dialog";

interface Node {
  tag?: string;
  text?: string;
  props: Record<string, unknown>;
  children: Node[];
}
const dom: DialogDom = {
  createElement: (tag) => ({ tag, props: {}, children: [] }),
  createTextNode: (text) => ({ text, props: {}, children: [] }),
  insertNode: (parent, node) => (parent as Node).children.push(node as Node),
  setProp: (node, name, value) => ((node as Node).props[name] = value),
};
const colors: DialogColors = {
  base: "base",
  muted: "muted",
  warning: "warning",
  border: "border",
  background: "bg",
};
const flat = (node: Node): string =>
  node.text !== undefined ? node.text : node.children.map(flat).join("");
const textLines = (box: Node): string[] =>
  box.children.filter((child) => child.tag === "box" && child.children.length).map(flat);

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const need = {
  id: "need_1",
  title: "Pick the admin route slug",
  detail: "Decide whether /admin should stay behind the flag.",
  agent: "Build",
  created: NOW - 12 * 60_000,
};

test("ages read just now, minutes, hours and days", () => {
  expect(relativeAge(NOW, NOW)).toBe("just now");
  expect(relativeAge(NOW - 12 * 60_000, NOW)).toBe("12 minutes ago");
  expect(relativeAge(NOW - 3 * 3600_000, NOW)).toBe("3 hours ago");
  expect(relativeAge(NOW - 2 * 86400_000, NOW)).toBe("2 days ago");
});

test("detail wraps at the content width", () => {
  const long = "word ".repeat(30).trim();
  const lines = wrapText(long, 20);
  expect(lines.length).toBeGreaterThan(1);
  for (const line of lines) expect(line.length).toBeLessThanOrEqual(20);
  expect(wrapText("a".repeat(30), 10)[0]).toBe("aaaaaaaaa…");
});

test("the dialog shows header, title, wrapped detail, source line and footer", () => {
  const wrapped = wrapText(need.detail, DIALOG_CONTENT_WIDTH);
  const lines = needDialogLines({ need, sessionTitle: "Better Auth reads (#675)", now: NOW });
  expect(lines.map((l) => l.spans.map((s) => s.text).join(""))).toEqual([
    "Needs you",
    "Pick the admin route slug",
    ...wrapped,
    "From Build · 12 minutes ago · Better Auth reads (#675)",
    "dismiss  d  close  esc",
  ]);
  const noAgent = needDialogLines({ need: { ...need, agent: undefined }, now: NOW });
  expect(noAgent.at(-2)!.spans[0]!.text).toBe("From 12 minutes ago");
  expect(noAgent.find((l) => l.kind === "header")!.spans[0]).toEqual({
    text: "Needs you",
    tone: "bold",
  });
});

test("the node is a bordered 64-column dialog with the title, source and footer", () => {
  const box = needDialogNode(dom, colors, {
    need,
    sessionTitle: "Better Auth reads (#675)",
    now: NOW,
  }) as Node;
  expect(box.props.width).toBe(64);
  expect(box.props.border).toBe(true);
  expect(box.props.borderColor).toBe("border");
  expect(box.props.backgroundColor).toBe("bg");
  expect(box.props.paddingTop).toBe(1);
  expect(box.props.paddingLeft).toBe(3);
  const drawn = textLines(box);
  expect(drawn[0]).toBe("Needs you" + " ".repeat(64 - 8 - 9 - 3) + "esc");
  expect(drawn[1]).toBe("Pick the admin route slug");
  expect(drawn.at(-1)).toBe("dismiss  d  close  esc");
});
