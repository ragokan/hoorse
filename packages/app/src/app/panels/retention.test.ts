// visitPanelTab (side-panel/retention.ts): the active tab heads the recent list, capped at
// three, so the panel keeps the last three tab bodies mounted. A close frees its place: the closed tab is forgotten,
// and a tab that was dropped from the list is not brought back by it (it mounts again only when visited).
//   nsh test src/app/panels/retention.test.ts
import { expect, test } from "nsh/test";
import { visitPanelTab } from "./retention";

test("recent tabs are most-recent-first, deduped and capped at three", () => {
  const all = ["a", "b", "c", "d"];
  expect(visitPanelTab([], "a", all)).toEqual(["a"]);
  expect(visitPanelTab(["a"], "b", all)).toEqual(["b", "a"]);
  expect(visitPanelTab(["b", "a"], "a", all)).toEqual(["a", "b"]);
  expect(visitPanelTab(["a", "b"], "c", all)).toEqual(["c", "a", "b"]);
  expect(visitPanelTab(["c", "a", "b"], "d", all)).toEqual(["d", "c", "a"]);
  const head = ["d", "c", "a"] as const;
  expect(visitPanelTab(head, "d", all)).toBe(head);
});

test("a close frees its place; an evicted tab is not brought back by it", () => {
  // Files, a, b, c were visited in that order: Files was dropped. Closing b leaves c and a; Files stays out.
  expect(visitPanelTab(["c", "b", "a"], "c", ["files", "a", "c"])).toEqual(["c", "a"]);
  // b was closed and the selection moved to a: b's place is free, and nothing else comes back.
  expect(visitPanelTab(["b", "a", "files"], "a", ["files", "a"])).toEqual(["a", "files"]);
  // The next tab opened takes the free place: all three open tabs are kept.
  expect(visitPanelTab(["a", "files"], "c", ["files", "a", "c"])).toEqual(["c", "a", "files"]);
  // Closed tabs go whether or not the head moves.
  const head = ["a", "b", "files"] as const;
  expect(visitPanelTab(head, "a", ["files", "a"])).toEqual(["a", "files"]);
  expect(visitPanelTab(["a", "files"], "a", ["files", "a"])).toEqual(["a", "files"]);
});
