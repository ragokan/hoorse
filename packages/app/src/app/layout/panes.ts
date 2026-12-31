// The window's areas as panes: from 600 pt up the sidebar, the main column and the side panel are rounded boxes on the
// darker `surface-shell`, PANE_GAP apart and PANE_GAP from the window's edge, with no line between them. Compact screens
// stay edge to edge, a fold keeps its own gap (WindowLayoutDivisionGap), and Trustme keeps the areas ruled off by lines.
import { computed } from "nsh";
import { trustme } from "#trustme";
import { isCompact } from "../platform/form-factor";
import { desktopDivisionLayout } from "../platform/window-layout";

/** The space round and between the panes. */
export const PANE_GAP = trustme ? 0 : 4;

export const panesShown = computed(() => PANE_GAP > 0 && !isCompact() && desktopDivisionLayout() === null);

/**
 * PANE_GAP in whole points round the split handle, which takes 1 pt of it (Shell.tsx HANDLE_POINT): each pane keeps 2
 * on its left and 1 on its right whichever of them show, and the shell (`SHELL_CLASS`) has the rest at the window's edge.
 */
const PANE_CLASS = "ml-0.5 mr-px overflow-hidden rounded-(--radius-pane)";
const SHELL_CLASS = "py-1 pl-0.5 pr-[3px]";
/** The width SHELL_CLASS takes from the columns. */
const SHELL_SIDES = 5;

export const paneClass = (): string => (panesShown() ? PANE_CLASS : "");
export const shellClass = (): string => (panesShown() ? SHELL_CLASS : "");
export const shellSides = (): number => (panesShown() ? SHELL_SIDES : 0);