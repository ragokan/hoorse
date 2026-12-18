// Pure tests of the Work layout rule and the header button's action.
//   nsh test src/features/work/layout.test.ts
import { expect, test } from "nsh/test";
import {
  WORK_CARD_GAP,
  WORK_CARD_RIGHT,
  WORK_CARD_WIDTH,
  WORK_CARD_WIDTH_WIDE,
  WORK_COLUMN_THRESHOLD,
  WORK_COLUMN_WIDTHS,
  WORK_FULL_TRANSCRIPT,
  WORK_MIN_TRANSCRIPT,
  WORK_WIDE_THRESHOLD,
  workButtonAction,
  workCardWidth,
  workColumnFits,
  workColumnThreshold,
  workPlacement,
  type WorkPlacementInput,
} from "./layout";
import { WORK_WIDTH_CHOICES, type WorkWidth } from "../../ui/appearance/settings";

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

// The Work column width setting (Settings › Appearance › Layout): Narrow, Standard (Beta 33's column) and three fixed steps over it.
const CHOICES = WORK_WIDTH_CHOICES.map((choice) => choice.id);
const widths = (choice: WorkWidth, contentWidths: number[]) => contentWidths.map((width) => workCardWidth(width, choice));

test("the five choices resolve to the column width: 200, Standard's 240 (264 on a wide window), 264, 300 and 336", () => {
  expect(CHOICES).toEqual(["narrow", "standard", "plus10", "plus25", "plus40"]);
  expect(WORK_COLUMN_WIDTHS).toEqual({ narrow: 200, plus10: 264, plus25: 300, plus40: 336 });
  // The steps are Standard's 240 pt plus 10%, 25% and 40%.
  expect([1.1, 1.25, 1.4].map((step) => Math.round(WORK_CARD_WIDTH * step))).toEqual([264, 300, 336]);
  const sweep = [900, 992, 1060, 1136, 1195, 1196, 1620, 1920];
  expect(widths("narrow", sweep)).toEqual(sweep.map(() => 200));
  expect(widths("plus10", sweep)).toEqual(sweep.map(() => 264));
  expect(widths("plus25", sweep)).toEqual(sweep.map(() => 300));
  expect(widths("plus40", sweep)).toEqual(sweep.map(() => 336));
  expect(widths("standard", sweep)).toEqual([240, 240, 240, 240, 240, 264, 264, 264]);
});

test("Standard is Beta 33: no choice and Standard give the same width, threshold and placement at every width", () => {
  expect(workColumnThreshold()).toBe(WORK_COLUMN_THRESHOLD);
  expect(workColumnThreshold("standard")).toBe(992);
  for (let contentWidth = 600; contentWidth <= 2000; contentWidth += 7) {
    expect(workCardWidth(contentWidth, "standard")).toBe(workCardWidth(contentWidth));
    for (const cardHidden of [false, true]) {
      for (const hasContent of [false, true]) {
        const input = { ...base, contentWidth, cardHidden, hasContent, hasTasks: !hasContent };
        expect(workPlacement({ ...input, workWidth: "standard" })).toBe(workPlacement(input));
        expect(workButtonAction({ ...input, workWidth: "standard" })).toBe(workButtonAction(input));
        expect(workColumnFits({ ...input, workWidth: "standard" })).toBe(workColumnFits(input));
      }
    }
  }
  // Beta 33's own numbers: the 992 pt threshold and the 264 pt step at 1196.
  expect(at(991, { workWidth: "standard" })).toBe("popover");
  expect(at(992, { workWidth: "standard" })).toBe("column");
  expect(workCardWidth(1195, "standard")).toBe(240);
  expect(workCardWidth(1196, "standard")).toBe(264);
});

test("a column needs its own width plus 32 pt of margins and the transcript's 720 pt: 952, 992, 1016, 1052 and 1088", () => {
  expect(CHOICES.map((choice) => workColumnThreshold(choice))).toEqual([952, 992, 1016, 1052, 1088]);
  for (const choice of CHOICES) {
    const threshold = workColumnThreshold(choice);
    expect(at(threshold - 1, { workWidth: choice })).toBe("popover");
    expect(at(threshold, { workWidth: choice })).toBe("column");
    expect(workColumnFits({ compact: false, panelShowing: false, contentWidth: threshold - 1, workWidth: choice })).toBe(false);
    expect(workColumnFits({ compact: false, panelShowing: false, contentWidth: threshold, workWidth: choice })).toBe(true);
    expect(workButtonAction({ ...base, contentWidth: threshold - 1, workWidth: choice })).toBe("open-popover");
    expect(workButtonAction({ ...base, contentWidth: threshold, workWidth: choice })).toBe("toggle-column");
    // The column that fits leaves the transcript its 720 pt, whatever the step.
    const column = workCardWidth(threshold, choice) + WORK_CARD_RIGHT + WORK_CARD_GAP;
    expect(threshold - column).toBeGreaterThanOrEqual(WORK_MIN_TRANSCRIPT);
  }
});

test("a column that does not fit its step falls back to the popover; the narrower steps keep theirs", () => {
  // 1296 pt window beside a 304 pt sidebar: 992 pt of content.
  expect(CHOICES.map((choice) => at(992, { workWidth: choice }))).toEqual(["column", "column", "popover", "popover", "popover"]);
  expect(workButtonAction({ ...base, contentWidth: 992, workWidth: "plus10" })).toBe("open-popover");
  // 1280 pt window: 976 pt of content, under Standard's 992 too, so only Narrow keeps the column.
  expect(CHOICES.map((choice) => at(976, { workWidth: choice }))).toEqual(["column", "popover", "popover", "popover", "popover"]);
  // 1060 pt of content: +10% (1016) and +25% (1052) fit, +40% (1088) does not.
  expect(CHOICES.map((choice) => at(1060, { workWidth: choice }))).toEqual(["column", "column", "column", "column", "popover"]);
  // 1396 pt of content (a 1700 pt window): room for all five.
  for (const choice of CHOICES) expect(at(1396, { workWidth: choice })).toBe("column");
  // Tasks alone have no popover: a column that does not fit leaves no card at all, for every step.
  for (const choice of ["plus10", "plus25", "plus40"] as const) {
    expect(at(workColumnThreshold(choice) - 1, { hasContent: false, hasTasks: true, workWidth: choice })).toBe("none");
    expect(workButtonAction({ ...base, hasContent: false, hasTasks: true, contentWidth: workColumnThreshold(choice) - 1, workWidth: choice })).toBe("none");
    expect(at(workColumnThreshold(choice), { hasContent: false, hasTasks: true, workWidth: choice })).toBe("column");
  }
  // The popover, tab and phone sheet are not the column: the width choice changes none of them.
  for (const choice of CHOICES) {
    expect(at(1240, { compact: true, workWidth: choice })).toBe("phone");
    expect(at(1240, { panelShowing: true, workWidth: choice })).toBe("panel-tab");
  }
});

test("a hidden column keeps its popover and button for every width", () => {
  for (const choice of CHOICES) {
    const threshold = workColumnThreshold(choice);
    expect(at(threshold, { cardHidden: true, workWidth: choice })).toBe("popover");
    expect(workButtonAction({ ...base, contentWidth: threshold, cardHidden: true, workWidth: choice })).toBe("toggle-column");
  }
});
