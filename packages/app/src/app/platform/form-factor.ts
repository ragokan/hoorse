// The platform contract (docs/mobile.md): which of the layouts and platform paths runs.
// Everyone reads these; nobody re-derives them from `platform` or `windowSize()`.
import { computed, platform, windowSize } from "nsh";

/** `MD_BREAKPOINT`: below it, the compact (phone) layout. */
export const MD_BREAKPOINT = 600;

/** `Platform.OS === "ios"` (iPad, iPhone). */
export const isIOS: boolean = platform.os === "ios";
/** `Platform.OS === "android"`. */
export const isAndroid: boolean = platform.os === "android";
/** The iOS and Android apps. */
export const isNative: boolean = isIOS || isAndroid;
/** The Mac, and `"web"` under tests. */
export const isDesktop: boolean = !isNative;
/**
 * NSH's mobile/tablet platforms: iOS, Android, Mac Catalyst and browsers in the phone or tablet idiom
 * (`platform.desktop` false). A narrow desktop window is still desktop.
 */
export const isMobilePlatform: boolean = !platform.desktop;
/**
 * The app runs as the Mac app (`platform.os`, the platform a headless test opens with). The desktop bridges
 * (editors, Finder, the folder picker) need it; `process.platform` names the machine running the runtime,
 * which is the Mac under every headless test, whatever platform it opens.
 */
export const isMacOS: boolean = platform.os === "macos";

/** The phone idiom: iPhone and Android phones (not iPad, tablets or the Mac). Decided once at startup. */
export const isPhoneIdiom: boolean = platform.idiom === "phone";

/**
 * The window is narrower than 600 pt. Reactive. The width is read in one
 * computed value: it notifies its readers only when the class changes, so a resize drag that keeps the class runs
 * none of the layouts that read `isCompact()`. Not NSH's `horizontalSizeClass()`: on iOS that is UIKit's class, not
 * this width rule, which would move the phone drawer and the iPad layout.
 */
const compactLayout = computed(() => windowSize().width < MD_BREAKPOINT);

export function isCompact(): boolean {
  return compactLayout();
}
