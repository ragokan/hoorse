// The touch floor as vertical press slop: a short field box or search row lifts to 44 pt on touch, and a pointer gets none.
// A headless press cannot make a real touch, so the resolved values are checked here.
import { expect, test } from "nsh/test";
import { verticalHitSlop } from "./hit-slop";

test("the vertical press slop lifts a short box to the 44 pt touch floor, and a pointer gets none", () => {
  expect(verticalHitSlop(30, "touch")).toEqual({ top: 7, bottom: 7 });
  expect(verticalHitSlop(32, "touch")).toEqual({ top: 6, bottom: 6 });
  expect(verticalHitSlop(34, "touch")).toEqual({ top: 5, bottom: 5 });
  expect(verticalHitSlop(44, "touch")).toEqual({ top: 0, bottom: 0 });
  expect(verticalHitSlop(30, "pointer")).toEqual({ top: 0, bottom: 0 });
});
