// One-off press targets (B1-B5, C5): each reaches its floor by the slop its helper returns, and no slop crosses a neighbour.
import { expect, test } from "nsh/test";
import { newTabHitSlop } from "./panel/tab-row";
import { openFileHitSlop, toolRowHitSlop } from "./timeline/rows/expandable-badge";
import { rowCheckboxHitSlop } from "./history/ui/rows";
import { automationActionHitSlop } from "./automations/row";
import { sidebarKebabHitSlop, sidebarPinHitSlop } from "./sidebar/components/SessionRow";

test("the side panel's New tab reaches 44 on touch vertically, stops at the Files tab sideways (4), and keeps 4 a side on the pointer", () => {
  expect(newTabHitSlop("touch")).toEqual({ top: 8, bottom: 8, left: 4, right: 4 });
  expect(newTabHitSlop("pointer")).toBe(4);
});

test("the tool-call header takes no top side (the message actions above keep it) and reaches the floor by its bottom: 44 touch, 28 pointer", () => {
  expect(toolRowHitSlop("touch")).toEqual({ top: 0, bottom: 12 });
  expect(toolRowHitSlop("pointer")).toEqual({ top: 0, bottom: 1 });
});

test("Open file's glyph button reaches 28 on the pointer by 3 a side", () => {
  expect(openFileHitSlop("pointer")).toEqual({ top: 3, bottom: 3, left: 3, right: 3 });
});

test("the history row checkbox reaches 44 on touch vertically; sideways it stops at its 28 pt slot (4 a side) on both sizings", () => {
  expect(rowCheckboxHitSlop("touch")).toEqual({ top: 12, bottom: 12, left: 4, right: 4 });
  expect(rowCheckboxHitSlop("pointer")).toEqual({ top: 6, bottom: 6, left: 4, right: 4 });
});

test("an automation's row action on a 32 pt frame lifts its vertical sides to 44 on touch; a 44 pt frame takes none", () => {
  expect(automationActionHitSlop(false, "touch")).toEqual({ top: 6, bottom: 6 });
  expect(automationActionHitSlop(true, "touch")).toEqual({ top: 0, bottom: 0 });
  expect(automationActionHitSlop(false, "pointer")).toEqual({ top: 0, bottom: 0 });
});

test("the sidebar pin is shown on touch: its vertical sides reach 44 (sideways it meets the kebab); the kebab stops at the 4 pt gap", () => {
  expect(sidebarPinHitSlop("touch")).toEqual({ top: 12, bottom: 12 });
  expect(sidebarPinHitSlop("pointer")).toEqual({ top: 6, bottom: 6 });
  expect(sidebarKebabHitSlop).toEqual({ top: 8, bottom: 8, left: 4, right: 8 });
});
