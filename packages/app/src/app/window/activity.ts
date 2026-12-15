// Whether the user can see the app and works in it, over NSH's app `lifecycle` and the windows'
// state. Read them in renders, computeds or effects freely: every read follows the
// signals it touches. On iOS and Android there are no windows to ask (`windowState()` and
// `focusedWindow()` are null): the app state alone decides.
import { computed, effect, lifecycle, untracked } from "nsh";
import { focusedWindow, windows, type WindowRef } from "nsh/desktop";
import { MAIN_WINDOW_ID, mainWindowOpen } from "./AppWindow";
import { windowless } from "./windowless";
import { isNative } from "../platform/form-factor";

/** NSH's app lifecycle: `"active"` in front, `"inactive"` visible without the focus, `"background"` hidden. */
export function appLifecycle(): "active" | "inactive" | "background" {
  return lifecycle();
}

/** The app is the frontmost app (lifecycle `"active"`). */
export const appActive = computed(() => lifecycle() === "active");

/** The window with the keyboard focus, or null while another app has it (and in a browser, which has no windows). */
export function focusedAppWindow(): WindowRef | null {
  return focusedWindow();
}

/** The window has the keyboard focus (in a browser: the page has it, lifecycle `"active"`). */
export function mainWindowFocused(): boolean {
  return windowless || isNative ? lifecycle() === "active" : focusedWindow()?.id === MAIN_WINDOW_ID;
}

/**
 * The user can see the app (data keeps flowing): the window is on the
 * screen, open, not minimized, not hidden, the app not in the background. In a browser, where
 * `windowState()` is null, the page not being hidden.
 */
export function appVisible(): boolean {
  if (isNative) return lifecycle() === "active";
  if (!mainWindowOpen() || lifecycle() === "background") return false;
  return windowless || (windows().find((win) => win.id === MAIN_WINDOW_ID)?.state()?.visible ?? false);
}

/**
 * isAppActivelyVisible: the app is visible and the user works in it (the window has the focus).
 * Notifications for what is on screen are suppressed while it holds.
 */
export function appActivelyVisible(): boolean {
  if (!appVisible() || lifecycle() !== "active") return false;
  return windowless || isNative || focusedWindow() !== null;
}

/**
 * Runs `listener` each time the app comes back to the front after it went to the background (a
 * phone unlocked, the app switched back to), for
 * Core's reconnects and readers. Call it in a component (or a service's register function's
 * component): it stops listening with it.
 */
export function useAppForeground(listener: () => void): void {
  let wasBackground = untracked(lifecycle) === "background";
  effect(() => {
    const state = lifecycle();
    if (state === "background") wasBackground = true;
    else if (state === "active" && wasBackground) {
      wasBackground = false;
      untracked(listener);
    }
  });
}

/** Runs `listener` each time the app goes to the background. Call it in a component, as `useAppForeground`. */
export function useAppBackground(listener: () => void): void {
  let previous = untracked(lifecycle);
  effect(() => {
    const state = lifecycle();
    if (state === "background" && previous !== "background") untracked(listener);
    previous = state;
  });
}
