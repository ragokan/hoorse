// Which presentation `nsh/base`'s pickers take, so src/ui styles the one that shows, and the compact sheet look
// they share (adaptive-modal-sheet.tsx `SheetBackground` / `SheetHandle`, menu-surface.tsx's sheet).
import { platform, View, windowSize } from "nsh";
import type { MenuPresentation } from "nsh/base";
import { isCompact } from "../../app/platform/form-factor";
import { FIT_CONTENT_MAX_HEIGHT, SHEET_HANDLE_BAR_CLASS } from "./bottom-sheet";

/** How a menu presents in a compact window (menu-context.ts `MenuCompactMode`): an anchored popover, or a bottom sheet. */
export type MenuCompactMode = "popover" | "sheet";

/**
 * Whether an `nsh/base` Menu or ContextMenu shows as a popup at its trigger rather than a sheet: a popover
 * on the desktops and in any regular-width (non-compact) window, iPad or Android or web alike, and in compact
 * unless the menu opts into the sheet; a sheet only below the 600 pt breakpoint (`isCompact()`,
 * `width < MD_BREAKPOINT`) for a `compactMode="sheet"` menu. `Menu` defaults to "popover", `ContextMenu` to
 * "sheet". Reactive (the window's width).
 */
export function menuPresentsAsPopup(compactMode: MenuCompactMode): boolean {
  return platform.desktop || !isCompact() || compactMode === "popover";
}

/** What a `Menu` or `ContextMenu` is told to present as: the popup where `menuPresentsAsPopup`, else the sheet. Passed explicitly, so which menus are popups stays this app's choice. Reactive (the window's width). */
export function menuPresentation(compactMode: MenuCompactMode): MenuPresentation {
  return menuPresentsAsPopup(compactMode) ? "popover" : "sheet";
}

/** Whether an `nsh/base` Select or Combobox shows as a popup (the desktops) rather than a sheet (phones and tablets). */
export function selectPresentsAsPopup(): boolean {
  return platform.desktop;
}

/** A content-sized picker sheet's cap: 80 % of the window (`maxDynamicContentSize`). Reactive. */
export function pickerSheetMaxHeight(): number {
  return windowSize().height * FIT_CONTENT_MAX_HEIGHT;
}

/** What screen readers call the grabber (the label `BottomSheet` gives its handle). */
export const SHEET_GRABBER_LABEL = "Bottom sheet handle";

/**
 * Gorhom's handle drawn by hand at the top of a sheet that draws its own panel (the tool-call sheet's
 * `surface2` panel on a transparent `BottomSheet`), where `nsh/base`'s grabber would sit outside that panel,
 * over the backdrop. Menu sheets take the pinned grabber above instead; this bar stands only where a grabber
 * cannot match the panel it sits on: 10 pt of padding around the handle bar (bottom-sheet.tsx SHEET_HANDLE_BAR_CLASS).
 */
export function SheetHandleBar() {
  return (
    <View class="py-[10px]" accessibilityElementsHidden>
      <View class={SHEET_HANDLE_BAR_CLASS} />
    </View>
  );
}
