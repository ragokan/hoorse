// Shell geometry.

/** `new BrowserWindow({ width: 1200, height: 800 })`. */
export const WINDOW_DEFAULT_SIZE = { width: 1200, height: 800 } as const;
/**
 * The Mac window stops at 600 pt, where the compact (phone) layout
 * starts; that layout runs on iOS and Android (and iPad Split View), not in a Mac window.
 */
export const WINDOW_MIN_SIZE = { width: 600, height: 400 } as const;
/**
 * Where the traffic lights sit (nsh.json `titleBar.controlsOffset`, which `AppWindow` repeats): 16 in and 16 down,
 * so their 12 pt discs centre on the 44 pt header row (`HEADER_INNER_HEIGHT`), as in the mockup's `.sb-top`.
 */
export const WINDOW_CONTROLS_OFFSET = { x: 16, y: 16 } as const;
export const APP_NAME = "Hoorse";

/** The traffic lights' corner, which content in the top-left corner leaves free. */
export const DESKTOP_TRAFFIC_LIGHT_WIDTH = 78;
export const DESKTOP_TRAFFIC_LIGHT_HEIGHT = 45;
/**
 * Every header row from `md` up (screen headers, the sidebar's chrome row, the side panel's tab rail): 44, one
 * touch target and the mockup's `.hd`, with a pointer too (ui `BAR_HEIGHT`).
 */
export const HEADER_INNER_HEIGHT = 44;
/** The compact layout's header row (`HEADER_INNER_HEIGHT_MOBILE`), below the safe area and its top padding. */
export const HEADER_INNER_HEIGHT_MOBILE = 56;
/** The phone's compact header row (the mockup's `.ph-hd`): 52 pt; 44 pt buttons fit with 4 pt above and below. */
export const COMPACT_PHONE_HEADER_HEIGHT = 52;
/**
 * A narrow Mac or web column's compact header: 8 pt above its row (`compactHeaderTopPadding`). A phone's row sits right
 * under the status bar, as the mockup's `.ph-hd` does.
 */
export const NARROW_COLUMN_HEADER_TOP_PADDING = 8;

/** The sidebar's width until the user drags it: the Ink & Signal mockup's 288 plus 16, so a row's folder · branch fits beside its status pill at the 15 pt default. */
export const DEFAULT_SIDEBAR_WIDTH = 304;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 600;
/** The main column never gets narrower than this beside the sidebar. */
export const MIN_DESKTOP_CENTER_WIDTH = 400;

/** The chat column's side padding on pointer and wide layouts: the transcript list, the composer and its dock share it. */
export const CHAT_COLUMN_SIDE_PADDING = 16;
/** The compact layout's dock padding (the mockup's .pdock); a phone's transcript adds `PHONE_TRANSCRIPT_TEXT_INSET`. */
export const COMPACT_CHAT_SIDE_PADDING = 8;
/** What a phone's transcript text sits in from the dock's padding: 14 from the edge in all (8 + 6; the mockup's `.ph-tx`). */
export const PHONE_TRANSCRIPT_TEXT_INSET = 6;
/** The chat column's side padding: 16 on pointer and wide layouts, 8 on compact screens. */
export function chatColumnSidePadding(compact: boolean): number {
  return compact ? COMPACT_CHAT_SIDE_PADDING : CHAT_COLUMN_SIDE_PADDING;
}

/** The chat column never gets narrower than this beside the side panel. */
export const SIDE_PANEL_CHAT_MIN_WIDTH = 400;
export const SIDE_PANEL_MIN_WIDTH = 320;
export const SIDE_PANEL_DEFAULT_WIDTH = 400;
/** A main column that fits the chat and the narrowest panel shows the panel as a column. */
export const SIDE_PANEL_COLUMN_MIN_WINDOW_WIDTH = SIDE_PANEL_CHAT_MIN_WIDTH + SIDE_PANEL_MIN_WIDTH;

/** The sidebar resize handle's hover highlight waits this long (`sidebar-resize-handle.tsx`). */
export const SIDEBAR_HANDLE_HIGHLIGHT_DELAY_MS = 100;
/** The side panel resize handle's hover highlight waits this long (`resize-handle.tsx`). */
export const SIDE_PANEL_HANDLE_HIGHLIGHT_DELAY_MS = 150;

/** The sidebar width as the dock shows it (`resolveDesktopSidebarWidth`). */
export function resolveDesktopSidebarWidth(input: {
  requestedWidth: number;
  viewportWidth: number;
}): number {
  const maximumVisibleWidth = Math.max(
    MIN_SIDEBAR_WIDTH,
    Math.min(MAX_SIDEBAR_WIDTH, input.viewportWidth - MIN_DESKTOP_CENTER_WIDTH),
  );
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(maximumVisibleWidth, input.requestedWidth));
}

/** `clampSidePanelWidth`: the column's width inside a main column of `folderWidth`. */
export function clampSidePanelWidth(input: {
  requestedWidth: number;
  folderWidth: number;
}): number {
  const maximum =
    input.folderWidth > 0
      ? Math.max(SIDE_PANEL_MIN_WIDTH, input.folderWidth - SIDE_PANEL_CHAT_MIN_WIDTH)
      : input.requestedWidth;
  return Math.max(SIDE_PANEL_MIN_WIDTH, Math.min(maximum, input.requestedWidth));
}
