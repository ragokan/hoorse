// Safe areas: on iOS and Android the status bar, the notch, the home indicator and the navigation bar;
// nothing on the Mac, where the insets are 0 and the traffic lights are the window chrome's (window/chrome.ts).
// Paddings use NSH's `env(safe-area-inset-*)`, which follows rotation natively; `safeInsets()` gives
// the numbers where code needs them.
import { safeArea, type Edges, type EnvValue } from "nsh";
import { isIOS, isNative } from "./form-factor";

export type SafeEdge = "top" | "right" | "bottom" | "left";

const ZERO: Edges = { top: 0, right: 0, bottom: 0, left: 0 };

/** The surface's safe-area insets in points (`useSafeAreaInsets()`): zero off iOS and Android. Reactive. */
export function safeInsets(): Edges {
  return isNative ? safeArea() : ZERO;
}

/**
 * A padding or margin of the inset at `edge` plus `extra` points (`insets.top + 8`). On Android an `env()`
 * value. On iOS the surface's numbers: in the main column's pages `env()` is the page's insets, and headless runs
 * report none for a page (README, NSH gaps); a rotation may show the old inset for a frame. Elsewhere `extra`.
 */
export function safeInset(edge: SafeEdge, extra = 0): number | EnvValue {
  if (!isNative) return extra;
  if (isIOS) return safeArea()[edge] + extra;
  const inset = `env(safe-area-inset-${edge})` as const;
  return extra === 0 ? inset : `calc(${inset} + ${extra}px)`;
}