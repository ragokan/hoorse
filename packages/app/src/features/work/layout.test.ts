// Pure tests of the Work layout rule and the header button's action.
//   nsh test src/features/work/layout.test.ts
import { expect, test } from "nsh/test";
import {
  WORK_CARD_GAP,
  WORK_CARD_RIGHT,
  WORK_CARD_WIDTH,
  WORK_COLUMN_THRESHOLD,
  WORK_MIN_TRANSCRIPT,
  workButtonAction,
  workPlacement,
  type WorkPlacementInput,
} from "./layout";

const base: WorkPlacementInput = { hasContent: true, compact: false, panelShowing: false, contentWidth: 1240, cardHidden: false };
const at = (contentWidth: number, extra: Partial<WorkPlacementInput> = {}) => workPlacement({ ...base, contentWidth, ...extra });

test("constants: the column threshold is 240 + 16 + 16 + 720 = 992", () => {
  expect([WORK_CARD_WIDTH, WORK_CARD_RIGHT, WORK_CARD_GAP, WORK_MIN_TRANSCRIPT]).toEqual([240, 16, 16, 720]);
  expect(WORK_COLUMN_THRESHOLD).toBe(992);
});

test("placement order: none, phone, panel-tab, column, popover", () => {
  expect(workPlacement({ ...base, hasContent: false })).toBe("none");
  expect(workPlacement({ ...base, hasContent: false, compact: true })).toBe("none");
  expect(workPlacement({ ...base, hasContent: false, panelShowing: true })).toBe("none");
  expect(at(1240, { compact: true })).toBe("phone");
  expect(at(1240, { compact: true, panelShowing: true })).toBe("phone");
  expect(at(1240, { panelShowing: true })).toBe("panel-tab");
  expect(at(1240, { panelShowing: true, cardHidden: true })).toBe("panel-tab");
});

test("widths below the threshold open the popover; at or above it the card is a column", () => {
  for (const width of [700, 900, 991]) {
    expect(at(width)).toBe("popover");
    expect(workButtonAction({ ...base, contentWidth: width })).toBe("open-popover");
  }
  for (const width of [992, 1100, 1240]) {
    expect(at(width)).toBe("column");
    expect(workButtonAction({ ...base, contentWidth: width })).toBe("toggle-column");
  }
  expect(at(992.5)).toBe("column");
});

test("a hidden column falls back to the popover and the button toggles the column", () => {
  for (const width of [992, 1100, 1240]) {
    expect(at(width, { cardHidden: true })).toBe("popover");
    expect(workButtonAction({ ...base, contentWidth: width, cardHidden: true })).toBe("toggle-column");
  }
  // Hidden makes no difference below the threshold: still the popover.
  expect(at(900, { cardHidden: true })).toBe("popover");
});

test("panel showing: placement is the tab; the button selects the tab at any width", () => {
  expect(at(900, { panelShowing: true })).toBe("panel-tab");
  expect(at(1240, { panelShowing: true })).toBe("panel-tab");
  expect(workButtonAction({ ...base, contentWidth: 900, panelShowing: true })).toBe("select-tab");
  expect(workButtonAction({ ...base, contentWidth: 1240, panelShowing: true })).toBe("select-tab");
});

test("no content or a phone: no Work button action", () => {
  expect(workButtonAction({ ...base, hasContent: false })).toBe("none");
  expect(workButtonAction({ ...base, compact: true })).toBe("none");
  expect(workButtonAction({ ...base, compact: true, panelShowing: true })).toBe("none");
});
