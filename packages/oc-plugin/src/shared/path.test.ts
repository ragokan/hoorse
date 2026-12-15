import { expect, test } from "bun:test";
import { withinRoot } from "./path";

test("a root contains itself and its children, never its parent or a sibling", () => {
  expect(withinRoot("/a/b", "/a/b")).toBe(true);
  expect(withinRoot("/a/b", "/a/b/c")).toBe(true);
  expect(withinRoot("/a/b", "/a/b/..drafts")).toBe(true);
  expect(withinRoot("/a/b", "/a")).toBe(false);
  expect(withinRoot("/a/b", "/a/bc")).toBe(false);
  expect(withinRoot("/a/b", "/a/b/../c")).toBe(false);
});
