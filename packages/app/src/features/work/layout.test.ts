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
  workColumnThreshold,
  workPlacement,
  type WorkPlacementInput,
} from "./layout";
import { MAX_WORK_WIDTH, MIN_WORK_WIDTH } from "../../ui/appearance/settings";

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

// The Work column width setting (Settings › Appearance › Layout): a whole percent over Standard's 240 pt, -17 to 100; 0 is Standard (Beta 33's column).
// -17 is the old Narrow (199 pt), 10, 25 and 40 the old steps (264, 300, 336 pt).
const STEPS = [-17, 0, 10, 25, 40];
const widths = (workWidth: number, contentWidths: number[]) => contentWidths.map((width) => workCardWidth(width, workWidth));

test("a width other than 0 is 240 pt plus its percent in whole points, fixed at every window width", () => {
  expect([MIN_WORK_WIDTH, MAX_WORK_WIDTH]).toEqual([-17, 100]);
  const sweep = [900, 992, 1060, 1136, 1195, 1196, 1620, 1920];
  expect(widths(-17, sweep)).toEqual(sweep.map(() => 199));
  expect(widths(10, sweep)).toEqual(sweep.map(() => 264));
  expect(widths(25, sweep)).toEqual(sweep.map(() => 300));
  expect(widths(40, sweep)).toEqual(sweep.map(() => 336));
  expect(widths(60, sweep)).toEqual(sweep.map(() => 384));
  expect(widths(100, sweep)).toEqual(sweep.map(() => 480));
  // The old steps' percents give their widths: +10% is the width a wide window gives Standard.
  expect([1.1, 1.25, 1.4].map((step) => Math.round(WORK_CARD_WIDTH * step))).toEqual([264, 300, 336]);
  // Whole points: 240 * 1.01 = 242.4, 240 * 1.07 = 256.8, 240 * 0.99 = 237.6.
  expect([1, 7, 33, -1].map((percent) => workCardWidth(1000, percent))).toEqual([242, 257, 319, 238]);
  for (let percent = MIN_WORK_WIDTH; percent <= MAX_WORK_WIDTH; percent++) {
    if (percent === 0) continue;
    const width = workCardWidth(1000, percent);
    expect(Number.isInteger(width)).toBe(true);
    expect(width).toBeGreaterThanOrEqual(199);
    expect(width).toBeLessThanOrEqual(480);
    expect(width).toBeGreaterThanOrEqual(workCardWidth(1000, percent - 1));
  }
});

test("0 is Beta 33: no width and 0 give the same width, threshold and placement at every width, and Standard still grows to 264", () => {
  expect(workColumnThreshold()).toBe(WORK_COLUMN_THRESHOLD);
  expect(workColumnThreshold(0)).toBe(992);
  for (let contentWidth = 600; contentWidth <= 2000; contentWidth += 7) {
    expect(workCardWidth(contentWidth, 0)).toBe(workCardWidth(contentWidth));
    for (const cardHidden of [false, true]) {
      for (const hasContent of [false, true]) {
        const input = { ...base, contentWidth, cardHidden, hasContent, hasTasks: !hasContent };
        expect(workPlacement({ ...input, workWidth: 0 })).toBe(workPlacement(input));
        expect(workButtonAction({ ...input, workWidth: 0 })).toBe(workButtonAction(input));
        expect(workColumnFits({ ...input, workWidth: 0 })).toBe(workColumnFits(input));
      }
    }
  }
  expect(at(991, { workWidth: 0 })).toBe("popover");
  expect(at(992, { workWidth: 0 })).toBe("column");
  expect(workCardWidth(1195, 0)).toBe(240);
  expect(workCardWidth(1196, 0)).toBe(264);
  // Any other width is fixed: +1% is 242 pt even on a window where Standard is 264.
  expect(workCardWidth(1620, 1)).toBe(242);
});

test("a column needs its own width plus 32 pt of margins and the transcript's 720 pt", () => {
  expect(STEPS.map((width) => workColumnThreshold(width))).toEqual([951, 992, 1016, 1052, 1088]);
  expect([60, 100].map((width) => workColumnThreshold(width))).toEqual([1136, 1232]);
  for (const width of [...STEPS, 60, 100]) {
    const threshold = workColumnThreshold(width);
    expect(at(threshold - 1, { workWidth: width })).toBe("popover");
    expect(at(threshold, { workWidth: width })).toBe("column");
    expect(workColumnFits({ compact: false, panelShowing: false, contentWidth: threshold - 1, workWidth: width })).toBe(false);
    expect(workColumnFits({ compact: false, panelShowing: false, contentWidth: threshold, workWidth: width })).toBe(true);
    expect(workButtonAction({ ...base, contentWidth: threshold - 1, workWidth: width })).toBe("open-popover");
    expect(workButtonAction({ ...base, contentWidth: threshold, workWidth: width })).toBe("toggle-column");
    // The column that fits leaves the transcript its 720 pt, whatever the width.
    const column = workCardWidth(threshold, width) + WORK_CARD_RIGHT + WORK_CARD_GAP;
    expect(threshold - column).toBeGreaterThanOrEqual(WORK_MIN_TRANSCRIPT);
  }
});

test("every width from -17 to 100 falls back to the popover one point under its threshold", () => {
  for (let width = MIN_WORK_WIDTH; width <= MAX_WORK_WIDTH; width++) {
    const threshold = workColumnThreshold(width);
    expect(threshold).toBe(workCardWidth(0, width) + WORK_CARD_RIGHT + WORK_CARD_GAP + WORK_MIN_TRANSCRIPT);
    expect(at(threshold - 1, { workWidth: width })).toBe("popover");
    expect(at(threshold, { workWidth: width })).toBe("column");
  }
});

test("a column that does not fit its width falls back to the popover; the narrower widths keep theirs", () => {
  // 1296 pt window beside a 304 pt sidebar: 992 pt of content.
  expect(STEPS.map((width) => at(992, { workWidth: width }))).toEqual(["column", "column", "popover", "popover", "popover"]);
  expect(workButtonAction({ ...base, contentWidth: 992, workWidth: 10 })).toBe("open-popover");
  // 1060 pt of content: -17, 0, +10% (1016) and +25% (1052) fit, +40% (1088) and +60% (1136) do not.
  expect([...STEPS, 60].map((width) => at(1060, { workWidth: width }))).toEqual(["column", "column", "column", "column", "popover", "popover"]);
  // 1136 pt of content, a 1440 pt window beside a 304 pt sidebar: +60% just fits, +100% (1232) does not.
  expect(at(1136, { workWidth: 60 })).toBe("column");
  expect(at(1136, { workWidth: 100 })).toBe("popover");
  // 1396 pt of content (a 1700 pt window): room for all of them.
  for (const width of [...STEPS, 60, 100]) expect(at(1396, { workWidth: width })).toBe("column");
  // Tasks alone have no popover: a column that does not fit leaves no card at all.
  for (const width of [10, 25, 40, 60, 100]) {
    expect(at(workColumnThreshold(width) - 1, { hasContent: false, hasTasks: true, workWidth: width })).toBe("none");
    expect(workButtonAction({ ...base, hasContent: false, hasTasks: true, contentWidth: workColumnThreshold(width) - 1, workWidth: width })).toBe("none");
    expect(at(workColumnThreshold(width), { hasContent: false, hasTasks: true, workWidth: width })).toBe("column");
  }
  // The popover, tab and phone sheet are not the column: the width changes none of them.
  for (const width of [...STEPS, 60, 100]) {
    expect(at(1240, { compact: true, workWidth: width })).toBe("phone");
    expect(at(1240, { panelShowing: true, workWidth: width })).toBe("panel-tab");
  }
});

test("a hidden column keeps its popover and button for every width", () => {
  for (const width of [...STEPS, 60, 100]) {
    const threshold = workColumnThreshold(width);
    expect(at(threshold, { cardHidden: true, workWidth: width })).toBe("popover");
    expect(workButtonAction({ ...base, contentWidth: threshold, cardHidden: true, workWidth: width })).toBe("toggle-column");
  }
});
