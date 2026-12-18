// Window chrome for the one macOS chrome mode ("native-mac": hidden title bar, traffic lights inset at 16,16).
// Every read follows the window it is read in: `windowState()` is the current window's while rendering, and
// the sidebar state is the shell's (layout/panel-state.ts).
import { windowState } from "nsh/desktop";
import { trustme } from "#trustme";
import { DESKTOP_TRAFFIC_LIGHT_HEIGHT, DESKTOP_TRAFFIC_LIGHT_WIDTH } from "../constants";
import { sidebarDocked, sidebarEnabled } from "../layout/panel-state";
import { isNative } from "../platform/form-factor";
import { windowless } from "./windowless";

/**
 * Trustme's web shell: the app is the page of a browser tab or an installed web app, so the window's controls belong to
 * the browser and the page leaves no room for traffic lights. Hoorse's web host (tests, screenshots) keeps the Mac
 * window's layout (windowless.ts), so this reads `#trustme`, which is null in its builds.
 */
const browserApp = windowless && trustme !== null;

export interface CornerObstruction {
  width: number;
  height: number;
}

/** The window is in full screen (no traffic lights). */
export function isFullScreen(): boolean {
  return windowState()?.mode === "fullScreen";
}

/**
 * The traffic lights' corner while they show; `null` in full screen, on iOS and Android and in Trustme's web shell, which
 * have no window controls in the app's corner (`useHasWindowChromeObstruction` is false there).
 */
export function topLeftObstruction(): CornerObstruction | null {
  return isNative || browserApp || isFullScreen() ? null : { width: DESKTOP_TRAFFIC_LIGHT_WIDTH, height: DESKTOP_TRAFFIC_LIGHT_HEIGHT };
}

export function hasTopLeftWindowControls(): boolean {
  return topLeftObstruction() !== null;
}

/** The docked sidebar holds the window's top-left corner (its chrome row sits under the lights). */
export function sidebarOwnsTopLeft(): boolean {
  return sidebarDocked() && hasTopLeftWindowControls();
}

/** The main column holds the top-left corner: no docked sidebar beside it. */
export function contentOwnsTopLeft(): boolean {
  return !sidebarOwnsTopLeft();
}

/**
 * Who draws the sidebar toggle: `"window"`, the shell's overlay beside the traffic lights;
 * `"content"` (full screen), the screen header's `SidebarMenuToggle` or the sidebar's own header;
 * `"none"` where the route has no sidebar.
 */
export function sidebarToggleOwner(): "none" | "window" | "content" {
  if (!sidebarEnabled()) return "none";
  return hasTopLeftWindowControls() ? "window" : "content";
}

/** Left padding a header row in the top-left corner adds for the traffic lights (0 elsewhere). */
export function headerLeadingInset(): number {
  return contentOwnsTopLeft() ? (topLeftObstruction()?.width ?? 0) : 0;
}
