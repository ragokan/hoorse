// Running without windows of our own: in a browser (`platform.os === "web"`, as under
// `nsh test --target web`, a headless Chrome) nsh/desktop has no windows and no menus. The page is
// the one surface: the main window's content renders in it at the viewport's size, and the
// desktop-only calls the shell makes at startup (the application menu, the Dock's reopen, the quit
// request, the window's state) are skipped or read from the page's lifecycle instead. The layout stays
// the macOS window's, traffic-light insets included, so screenshots there match the AppKit build's.
// Trustme's web shell, the one product that runs in a browser, is the exception: its page holds no window corner (chrome.ts).
import { platform } from "nsh";
import { isNative } from "../platform/form-factor";

/** The shell runs in a browser page, without windows or menus of its own (fixed for the run). */
export const windowless: boolean = platform.os === "web";

/**
 * The platform has windows of the app's own, an application menu, a title bar with window controls
 * and a quit request: the Mac. Not a browser page (`windowless`), not iOS or Android, where
 * nsh/desktop does nothing and the shell skips those calls.
 */
export const desktopWindows: boolean = !windowless && !isNative;