// Pure tests of the Work layout rule and the header button's action.
//   nsh test src/features/work/layout.test.ts
import { expect, test } from "nsh/test";
import {
  WORK_CARD_GAP,
  WORK_CARD_RIGHT,
  WORK_CARD_WIDTH,
  WORK_CARD_WIDTH_BROAD,
  WORK_CARD_WIDTH_NARROW,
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

// The Work column width setting (Settings › Appearance › Layout): Narrow and Wide are fixed, Standard is Beta 33's column.
const widths = (choice: Parameters<typeof workCardWidth>[1], contentWidths: number[]) => contentWidths.map((width) => workCardWidth(width, choice));

test("the three widths resolve to the column width: 200, Standard's 240 (264 on a wide window), 336", () => {
  expect([WORK_CARD_WIDTH_NARROW, WORK_CARD_WIDTH_BROAD]).toEqual([200, 336]);
  const sweep = [900, 992, 1060, 1136, 1195, 1196, 1620, 1920];
  expect(widths("narrow", sweep)).toEqual(sweep.map(() => 200));
  expect(widths("wide", sweep)).toEqual(sweep.map(() => 336));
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

test("a column needs its own width plus 32 pt of margins and the transcript's 720 pt: 952, 992 and 1088", () => {
  expect([workColumnThreshold("narrow"), workColumnThreshold("standard"), workColumnThreshold("wide")]).toEqual([952, 992, 1088]);
  for (const choice of ["narrow", "standard", "wide"] as const) {
    const threshold = workColumnThreshold(choice);
    expect(at(threshold - 1, { workWidth: choice })).toBe("popover");
    expect(at(threshold, { workWidth: choice })).toBe("column");
    expect(workColumnFits({ compact: false, panelShowing: false, contentWidth: threshold - 1, workWidth: choice })).toBe(false);
    expect(workColumnFits({ compact: false, panelShowing: false, contentWidth: threshold, workWidth: choice })).toBe(true);
    expect(workButtonAction({ ...base, contentWidth: threshold - 1, workWidth: choice })).toBe("open-popover");
    expect(workButtonAction({ ...base, contentWidth: threshold, workWidth: choice })).toBe("toggle-column");
  }
});

test("a Wide column on a window it does not fit falls back to the popover; Standard and Narrow still show theirs", () => {
  // 1296 pt window beside a 304 pt sidebar: 992 pt of content.
  expect([at(992, { workWidth: "narrow" }), at(992, { workWidth: "standard" }), at(992, { workWidth: "wide" })]).toEqual(["column", "column", "popover"]);
  expect(workButtonAction({ ...base, contentWidth: 992, workWidth: "wide" })).toBe("open-popover");
  // 1280 pt window: 976 pt of content, under Standard's 992 too, so only Narrow keeps the column.
  expect([at(976, { workWidth: "narrow" }), at(976, { workWidth: "standard" }), at(976, { workWidth: "wide" })]).toEqual(["column", "popover", "popover"]);
  // 1440 pt window: 1136 pt of content, room for all three.
  for (const choice of ["narrow", "standard", "wide"] as const) expect(at(1136, { workWidth: choice })).toBe("column");
  // Tasks alone have no popover: a Wide column that does not fit leaves no card at all.
  expect(at(992, { hasContent: false, hasTasks: true, workWidth: "wide" })).toBe("none");
  expect(workButtonAction({ ...base, hasContent: false, hasTasks: true, contentWidth: 992, workWidth: "wide" })).toBe("none");
  // The popover, tab and phone sheet are not the column: the width choice changes none of them.
  for (const choice of ["narrow", "standard", "wide"] as const) {
    expect(at(1240, { compact: true, workWidth: choice })).toBe("phone");
    expect(at(1240, { panelShowing: true, workWidth: choice })).toBe("panel-tab");
  }
});

test("a hidden column keeps its popover and button for every width", () => {
  for (const choice of ["narrow", "standard", "wide"] as const) {
    const threshold = workColumnThreshold(choice);
    expect(at(threshold, { cardHidden: true, workWidth: choice })).toBe("popover");
    expect(workButtonAction({ ...base, contentWidth: threshold, cardHidden: true, workWidth: choice })).toBe("toggle-column");
  }
});
