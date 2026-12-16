// The compact sidebar's nav rows (40 pt, stacked with no gap): each keeps its 2 pt slop only on its outer sides.
import { expect, test } from "nsh/test";
import { navRowHitSlop } from "./NavRows";

test("a nav row keeps its 2 pt only on the sides facing no neighbour; no slop without the compact floor", () => {
  expect(navRowHitSlop(true, false, 2)).toEqual({ top: 2, bottom: 0 });
  expect(navRowHitSlop(false, false, 2)).toEqual({ top: 0, bottom: 0 });
  expect(navRowHitSlop(false, true, 2)).toEqual({ top: 0, bottom: 2 });
  expect(navRowHitSlop(true, true, undefined)).toBeUndefined();
});
