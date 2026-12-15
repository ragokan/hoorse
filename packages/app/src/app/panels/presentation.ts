// How the side panel presents (side-panel/presentation.ts resolveSidePanelPresentation): a column while
// the main column fits the chat and the narrowest panel, else a bottom sheet. Its own module so the
// store's reveal and hide can read it without importing the route-aware `active.ts`.
import { SIDE_PANEL_COLUMN_MIN_WINDOW_WIDTH } from "../constants";
import { sidebarDocked, sidebarWidth, viewportWidth } from "../layout/panel-state";

export type SidePanelPresentation = "column" | "sheet";

/** A column while the main column fits the chat and the narrowest panel, else a bottom sheet (SidePanelSheet). */
export function sidePanelPresentation(): SidePanelPresentation {
  const dock = sidebarDocked() ? sidebarWidth() : 0;
  return viewportWidth() - dock >= SIDE_PANEL_COLUMN_MIN_WINDOW_WIDTH ? "column" : "sheet";
}

/** A column shows while it is open and focus mode doesn't hide it; a sheet shows while it is up (isSidePanelShowing). */
export function isSidePanelShowing(input: {
  presentation: SidePanelPresentation;
  open: boolean;
  sheetOpen: boolean;
  /** Desktop focus mode, which hides the column but not the sheet. */
  focusMode: boolean;
}): boolean {
  return input.presentation === "column" ? input.open && !input.focusMode : input.sheetOpen;
}
