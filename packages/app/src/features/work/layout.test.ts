// Pure tests of the Work layout rule and the header button's action.
//   nsh test src/features/work/layout.test.ts
import { expect, test } from "nsh/test";
import {
  WORK_CARD_GAP,
  WORK_CARD_RIGHT,
  WORK_CARD_WIDTH,
  WORK_CARD_WIDTH_WIDE,
  WORK_COLUMN_THRESHOLD,
  WORK_FULL_TRANSCRIPT,
  WORK_MIN_TRANSCRIPT,
  WORK_WIDE_THRESHOLD,
  workButtonAction,
  workCardWidth,
  workColumnFits,
  workPlacement,
  type WorkPlacementInput,
} from "./layout";

const base: WorkPlacementInput = { hasContent: true, hasTasks: false, compact: false, panelShowing: false, contentWidth: 1240, cardHidden: false };
const at = (contentWidth: number, extra: Partial<WorkPlacementInput> = {}) => workPlacement({ ...base, contentWidth, ...extra });

test("constants: the column threshold is 240 + 16 + 16 + 720 = 992", () => {
  expect([WORK_CARD_WIDTH, WORK_CARD_RIGHT, WORK_CARD_GAP, WORK_MIN_TRANSCRIPT]).toEqual([240, 16, 16, 720]);
  expect(WORK_COLUMN_THRESHOLD).toBe(992);
});

test("wide column: 264 once the transcript keeps its full 900 pt beside it, else 240", () => {
  expect([WORK_CARD_WIDTH_WIDE, WORK_FULL_TRANSCRIPT]).toEqual([264, 900]);
  expect(WORK_WIDE_THRESHOLD).toBe(1196); // 264 + 16 + 16 + 900
  for (const width of [992, 1100, 1195, 1195.5]) expect(workCardWidth(width)).toBe(240);
  for (const width of [1196, 1240, 1620, 1920]) expect(workCardWidth(width)).toBe(264);
  // 1920 pt window, 300 pt sidebar: 1620 pt beside it.
  expect(workCardWidth(1920 - 300)).toBe(264);
});

test("the wide width does not move the 720 pt column threshold or the placement", () => {
  expect(WORK_COLUMN_THRESHOLD).toBe(992);
  expect(at(991)).toBe("popover");
  expect(at(992)).toBe("column");
  expect(at(1195)).toBe("column");
  expect(at(1196)).toBe("column");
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

// Tasks draw in the column only: on their own they make a column (the composer keeps its Tasks pill everywhere else).
const tasksOnly: Partial<WorkPlacementInput> = { hasContent: false, hasTasks: true };

test("tasks alone: the column where it fits, no card anywhere else", () => {
  expect(at(991, tasksOnly)).toBe("none");
  expect(at(992, tasksOnly)).toBe("column");
  expect(at(1240, tasksOnly)).toBe("column");
  expect(at(1240, { ...tasksOnly, compact: true })).toBe("none");
  expect(at(1240, { ...tasksOnly, panelShowing: true })).toBe("none");
  expect(at(900, { ...tasksOnly, panelShowing: true })).toBe("none");
});

test("tasks add no phone sheet, tab or popover to a session that has content", () => {
  expect(at(1240, { hasTasks: true })).toBe("column");
  expect(at(900, { hasTasks: true })).toBe("popover");
  expect(at(1240, { hasTasks: true, compact: true })).toBe("phone");
  expect(at(1240, { hasTasks: true, panelShowing: true })).toBe("panel-tab");
});

test("a hidden column of tasks alone keeps the header's Work button, which shows it again", () => {
  expect(at(1240, { ...tasksOnly, cardHidden: true })).toBe("popover");
  expect(workButtonAction({ ...base, ...tasksOnly, contentWidth: 1240, cardHidden: true })).toBe("toggle-column");
  expect(workButtonAction({ ...base, ...tasksOnly, contentWidth: 1240 })).toBe("toggle-column");
  // Narrower, or with the panel or the phone layout: nothing to toggle or open.
  expect(at(900, { ...tasksOnly, cardHidden: true })).toBe("none");
  expect(workButtonAction({ ...base, ...tasksOnly, contentWidth: 900 })).toBe("none");
  expect(workButtonAction({ ...base, ...tasksOnly, panelShowing: true })).toBe("none");
  expect(workButtonAction({ ...base, ...tasksOnly, compact: true })).toBe("none");
});

test("workColumnFits is the room alone: width, no compact layout, no side panel", () => {
  expect(workColumnFits({ compact: false, panelShowing: false, contentWidth: 992 })).toBe(true);
  expect(workColumnFits({ compact: false, panelShowing: false, contentWidth: 991 })).toBe(false);
  expect(workColumnFits({ compact: true, panelShowing: false, contentWidth: 1240 })).toBe(false);
  expect(workColumnFits({ compact: false, panelShowing: true, contentWidth: 1240 })).toBe(false);
});

test("no content or a phone: no Work button action", () => {
  expect(workButtonAction({ ...base, hasContent: false, hasTasks: false })).toBe("none");
  expect(workButtonAction({ ...base, compact: true })).toBe("none");
  expect(workButtonAction({ ...base, compact: true, panelShowing: true })).toBe("none");
});
