// The shared press-area rules: touch frames reach 44 pt and pointer frames reach 28 pt through hitSlop,
// with side-by-side buttons taking at most half the gap between them.
//   nsh test src/ui/controls/dev/hit-slop.test.tsx
import { expect, test } from "nsh/test";
import { clearButtonHitSlop, rowIconHitSlop, rowIconRunHitSlop, slopAtLeast, verticalHitSlop } from "../../../ui";

test("row icon buttons reach the press floor, keeping half their gap between neighbours", () => {
  // Mac pointer: a 24 pt frame takes 2 a side (28); a 22 pt frame 3 a side (28).
  expect(rowIconHitSlop(24, 2, "pointer")).toEqual({ top: 2, bottom: 2, left: 1, right: 1 });
  expect(rowIconHitSlop(24, 8, "pointer")).toEqual({ top: 2, bottom: 2, left: 2, right: 2 });
  expect(rowIconHitSlop(22, 8, "pointer")).toEqual({ top: 3, bottom: 3, left: 3, right: 3 });
  // Touch: a 24 pt frame takes 10 a side (44); a 22 pt frame 11 a side (44).
  expect(rowIconHitSlop(24, 2, "touch")).toEqual({ top: 10, bottom: 10, left: 1, right: 1 });
  expect(rowIconHitSlop(22, 8, "touch")).toEqual({ top: 11, bottom: 11, left: 4, right: 4 });
  // A frame already at the floor takes no slop; without a gap every side reaches the floor.
  expect(rowIconHitSlop(44, undefined, "touch")).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
  expect(rowIconHitSlop(20, undefined, "pointer")).toEqual({ top: 4, bottom: 4, left: 4, right: 4 });
});

test("row icon runs give each free outer side the floor and cap only the sides toward a neighbour", () => {
  // Touch, a 2 pt footer run: the outer sides reach 10; facing sides take half the gap (1).
  expect(rowIconRunHitSlop(24, 2, "only", "touch")).toEqual({ top: 10, bottom: 10, left: 10, right: 10 });
  expect(rowIconRunHitSlop(24, 2, "first", "touch")).toEqual({ top: 10, bottom: 10, left: 10, right: 1 });
  expect(rowIconRunHitSlop(24, 2, "middle", "touch")).toEqual({ top: 10, bottom: 10, left: 1, right: 1 });
  expect(rowIconRunHitSlop(24, 2, "last", "touch")).toEqual({ top: 10, bottom: 10, left: 1, right: 10 });
  // An 8 pt trailing row: Rewind is the first 24 pt button, Copy message the last 22 pt one, or alone.
  expect(rowIconRunHitSlop(24, 8, "first", "touch")).toEqual({ top: 10, bottom: 10, left: 10, right: 4 });
  expect(rowIconRunHitSlop(22, 8, "last", "touch")).toEqual({ top: 11, bottom: 11, left: 4, right: 11 });
  expect(rowIconRunHitSlop(22, 8, "only", "touch")).toEqual({ top: 11, bottom: 11, left: 11, right: 11 });
  // The pointer keeps the 28 pt floor on the free sides and half the gap inside.
  expect(rowIconRunHitSlop(24, 2, "first", "pointer")).toEqual({ top: 2, bottom: 2, left: 2, right: 1 });
  expect(rowIconRunHitSlop(24, 2, "last", "pointer")).toEqual({ top: 2, bottom: 2, left: 1, right: 2 });
});

test("a small 32 pt button lifts to 44 on touch by its vertical sides alone", () => {
  expect(verticalHitSlop(32, "touch")).toEqual({ top: 6, bottom: 6 });
  expect(verticalHitSlop(32, "pointer")).toEqual({ top: 0, bottom: 0 });
});

test("info tips and search clear buttons reach 44 on touch without losing their pointer slop or the input's text", () => {
  // A 22 pt info tip: 11 a side to 44 on touch; the Mac keeps its 8 pt slop (38).
  expect(slopAtLeast(22, 8, "touch")).toBe(11);
  expect(slopAtLeast(22, 8, "pointer")).toBe(8);
  // A 14 pt clear button in an 8 pt gap: 15 a side to 44, but at most 4 toward the input's text area.
  expect(clearButtonHitSlop(14, 8, 8, "touch")).toEqual({ top: 15, bottom: 15, left: 4, right: 15 });
  expect(clearButtonHitSlop(14, 8, 8, "pointer")).toBe(8);
});
