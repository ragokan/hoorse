// Where the Work card shows for a session: its placement and what a press of the header's Work
// button does. Pure; thresholds from INTERFACES §6 (the transcript keeps 720 pt beside the card).
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §6

/** The card column's width (card) and the gaps around it. */
export const WORK_CARD_WIDTH = 240;
export const WORK_CARD_RIGHT = 16;
export const WORK_CARD_TOP = 12;
export const WORK_CARD_GAP = 16;
/** The transcript keeps at least this many points beside the card's column (240 + 16 + 16 + 720 = 992). */
export const WORK_MIN_TRANSCRIPT = 720;

/** The content width at which the card fits as its own column beside the transcript. */
export const WORK_COLUMN_THRESHOLD = WORK_CARD_WIDTH + WORK_CARD_RIGHT + WORK_CARD_GAP + WORK_MIN_TRANSCRIPT;

export type WorkPlacement = "none" | "column" | "popover" | "panel-tab" | "phone";

export interface WorkPlacementInput {
  /** Needs, links or a repository to show. */
  hasContent: boolean;
  /** The shell is a phone / below 720: the side panel is a sheet. */
  compact: boolean;
  /** The session's side panel column or sheet is showing. */
  panelShowing: boolean;
  /** The width beside the sidebar. */
  contentWidth: number;
  /** The per-device choice (NSH Storage), default false. */
  cardHidden: boolean;
}

/**
 * Evaluated in the contract's order: none (!hasContent), phone (compact), panel-tab (panelShowing),
 * column (the column fits and the user has not hidden the card), else popover (too narrow, or hidden).
 */
export function workPlacement(input: WorkPlacementInput): WorkPlacement {
  if (!input.hasContent) return "none";
  if (input.compact) return "phone";
  if (input.panelShowing) return "panel-tab";
  if (!input.cardHidden && input.contentWidth >= WORK_COLUMN_THRESHOLD) return "column";
  return "popover";
}

export type WorkButtonAction = "select-tab" | "toggle-column" | "open-popover" | "none";

/**
 * What pressing the header's Work button does: panel showing selects the Work tab; a width that
 * fits the column toggles the user's cardHidden; otherwise it opens the popover. No content or the
 * phone layout shows no button.
 */
export function workButtonAction(input: WorkPlacementInput): WorkButtonAction {
  if (!input.hasContent || input.compact) return "none";
  if (input.panelShowing) return "select-tab";
  if (input.contentWidth >= WORK_COLUMN_THRESHOLD) return "toggle-column";
  return "open-popover";
}
