// The phone side-panel sheet's detents: it opens at 65 % of the window (what a Git tab's commit box and a short list
// need) and a drag takes it to 92 % for a long tree or a diff.
//   nsh test src/app/panels/sheet-snap-points.test.ts
import { expect, test } from "nsh/test";
import { snapPointHeight } from "../../ui/mobile/bottom-sheet";
import { SIDE_PANEL_SHEET_SNAP_POINTS } from "./SidePanelSheet";

const heights = (windowHeight: number) => SIDE_PANEL_SHEET_SNAP_POINTS.map((point) => snapPointHeight(point, windowHeight));

test("two detents, ascending: the sheet opens at the first and expands to the second", () => {
  expect(SIDE_PANEL_SHEET_SNAP_POINTS).toEqual(["65%", "92%"]);
  expect(heights(844)).toEqual([549, 776]);
  expect(heights(915)).toEqual([595, 842]);
});

test("the opening height leaves the chat's header visible above it and is well under the expanded one", () => {
  for (const windowHeight of [640, 740, 844, 915, 1194]) {
    const [open, expanded] = heights(windowHeight);
    expect(open!).toBeLessThan(expanded! - 100);
    expect(expanded!).toBeLessThanOrEqual(windowHeight * 0.92 + 1);
  }
});
