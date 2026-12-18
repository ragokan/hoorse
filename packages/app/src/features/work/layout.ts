// Where the Work card shows for a session: its placement and what a press of the header's Work
// button does. Pure; thresholds from INTERFACES §6 (the transcript keeps 720 pt beside the card).
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §6

import type { WorkWidth } from "../../ui/appearance/settings";

/** The card column's width (card) and the gaps around it. */
export const WORK_CARD_WIDTH = 240;
/** The card column's width on a wide window (WORK_CARD_WIDTH + 10%). */
export const WORK_CARD_WIDTH_WIDE = 264;
export const WORK_CARD_RIGHT = 16;
export const WORK_CARD_TOP = 12;
export const WORK_CARD_GAP = 16;
/** The transcript keeps at least this many points beside the card's column (240 + 16 + 16 + 720 = 992). */
export const WORK_MIN_TRANSCRIPT = 720;

/** The chat's Standard max width (`content-max-width`): the transcript beside a wide column keeps all of it. */
export const WORK_FULL_TRANSCRIPT = 900;

/**
 * The column's width for every Work column width choice but Standard (Settings › Appearance › Layout), fixed at any window
 * width: Narrow, and Standard's 240 pt plus 10% (the width a wide window gives Standard), 25% and 40%.
 * +40% is 336 + 32 + 720 = 1088 pt of content beside the sidebar.
 */
export const WORK_COLUMN_WIDTHS = {
  narrow: 200,
  plus10: WORK_CARD_WIDTH_WIDE,
  plus25: 300,
  plus40: 336,
} as const satisfies Record<Exclude<WorkWidth, "standard">, number>;

/** The content width at which the Standard card fits as its own column beside the transcript. */
export const WORK_COLUMN_THRESHOLD = WORK_CARD_WIDTH + WORK_CARD_RIGHT + WORK_CARD_GAP + WORK_MIN_TRANSCRIPT;

/** The content width at which the wide column still leaves the transcript its full chat width (264 + 16 + 16 + 900 = 1196). */
export const WORK_WIDE_THRESHOLD = WORK_CARD_WIDTH_WIDE + WORK_CARD_RIGHT + WORK_CARD_GAP + WORK_FULL_TRANSCRIPT;

/**
 * The column card's width for the saved Work column width and the content width beside the sidebar. Every choice but
 * Standard is a fixed width (`WORK_COLUMN_WIDTHS`). Standard (the default, and how Beta 33 drew the column) is the wide
 * width once the transcript keeps its full chat width beside it, else the base width. A function of the layout and the
 * choice only, so it follows a window resize with the rest of the layout. The popover, the tab and the sheet do not use it.
 */
export function workCardWidth(contentWidth: number, choice: WorkWidth = "standard"): number {
  if (choice !== "standard") return WORK_COLUMN_WIDTHS[choice];
  return contentWidth >= WORK_WIDE_THRESHOLD ? WORK_CARD_WIDTH_WIDE : WORK_CARD_WIDTH;
}

/**
 * The content width at which the card fits as its own column beside the transcript: the chosen column's narrowest width
 * plus the margins and the transcript's 720 pt. Standard's is 992 (the wide step only applies past it).
 */
export function workColumnThreshold(choice: WorkWidth = "standard"): number {
  const card = choice === "standard" ? WORK_CARD_WIDTH : workCardWidth(0, choice);
  return card + WORK_CARD_RIGHT + WORK_CARD_GAP + WORK_MIN_TRANSCRIPT;
}

export type WorkPlacement = "none" | "column" | "popover" | "panel-tab" | "phone";

export interface WorkPlacementInput {
  /** Needs, links or a repository to show. */
  hasContent: boolean;
  /**
   * The session has tasks (or a failed read of them) to list. They draw in the column and nowhere else in the card,
   * so on their own they make a column and never a popover, a tab or a phone sheet.
   */
  hasTasks: boolean;
  /** The shell is a phone / below 720: the side panel is a sheet. */
  compact: boolean;
  /** The session's side panel column or sheet is showing. */
  panelShowing: boolean;
  /** The width beside the sidebar. */
  contentWidth: number;
  /** The session's saved hidden choice (NSH Storage), default false (the column shows). */
  cardHidden: boolean;
  /** The saved Work column width (Settings › Appearance), default Standard: it sets the width the column needs to fit. */
  workWidth?: WorkWidth;
}

/** The column fits beside the transcript: a layout that has the room, whatever the session has to show. */
export function workColumnFits(input: Pick<WorkPlacementInput, "compact" | "panelShowing" | "contentWidth" | "workWidth">): boolean {
  return !input.compact && !input.panelShowing && input.contentWidth >= workColumnThreshold(input.workWidth);
}

/**
 * Evaluated in the contract's order: none (nothing to show), phone (compact), panel-tab (panelShowing),
 * column (the column fits and the user has not hidden the card), else popover (too narrow, or hidden).
 * Tasks alone (no `hasContent`) have no phone sheet, tab or popover: only the column, else none. A column the
 * user hid is still "popover" (the place the header's Work button keeps), so the button can show it again.
 */
export function workPlacement(input: WorkPlacementInput): WorkPlacement {
  if (!input.hasContent && !input.hasTasks) return "none";
  if (input.compact) return input.hasContent ? "phone" : "none";
  if (input.panelShowing) return input.hasContent ? "panel-tab" : "none";
  const fits = input.contentWidth >= workColumnThreshold(input.workWidth);
  if (!input.cardHidden && fits) return "column";
  return input.hasContent || fits ? "popover" : "none";
}

export type WorkButtonAction = "select-tab" | "toggle-column" | "open-popover" | "none";

/**
 * What pressing the header's Work button does: panel showing selects the Work tab; a width that
 * fits the column toggles the user's cardHidden; otherwise it opens the popover. No content or the
 * phone layout shows no button; tasks alone have only the column to toggle.
 */
export function workButtonAction(input: WorkPlacementInput): WorkButtonAction {
  if ((!input.hasContent && !input.hasTasks) || input.compact) return "none";
  if (input.panelShowing) return input.hasContent ? "select-tab" : "none";
  if (input.contentWidth >= workColumnThreshold(input.workWidth)) return "toggle-column";
  return input.hasContent ? "open-popover" : "none";
}
