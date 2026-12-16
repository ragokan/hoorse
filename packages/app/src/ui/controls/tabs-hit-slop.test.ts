// The side panel's tabs: a 28 pt tab lifts its vertical sides to 44 on touch; the close X takes 12 a side vertically.
import { expect, test } from "nsh/test";
import { tabCloseHitSlop, tabHitSlop } from "./tabs";

test("a 28 pt tab lifts its vertical sides to 44 on touch; the pointer keeps none", () => {
  expect(tabHitSlop("touch")).toEqual({ top: 8, bottom: 8 });
  expect(tabHitSlop("pointer")).toEqual({ top: 0, bottom: 0 });
});

test("the close X takes 12 a side vertically on touch (44 with its 20 pt box) and keeps its 4 pt on the pointer", () => {
  expect(tabCloseHitSlop("touch")).toEqual({ top: 12, bottom: 12, left: 4, right: 4 });
  expect(tabCloseHitSlop("pointer")).toBe(4);
});
