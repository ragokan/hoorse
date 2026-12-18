// The phone side-panel sheet's detents: it opens at 65 % of the window (what a Git tab's commit box and a short list
// need) and a drag takes it to 92 % for a long tree or a diff.
//   nsh test src/app/panels/sheet-snap-points.test.ts
import { expect, test } from "nsh/test";
import { snapPointHeight } from "../../ui";
import { SIDE_PANEL_SHEET_SNAP_POINTS } from "./SidePanelSheet";

const heights = (windowHeight: number) => SIDE_PANEL_SHEET_SNAP_POINTS.map((point) => snapPointHeight(point, windowHeight));

test("two detents, ascending: the sheet opens at the first and expands to the second", () => {
  expect(SIDE_PANEL_SHEET_SNAP_POINTS).toEqual(["65%", "92%"]);
  expect(heights(844)).toEqual([549, 776]);
  expect(heights(915)).toEqual([595, 842]);
});

