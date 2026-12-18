// The browser's own bars take their colour from the page: the status bar and the navigation bar of an installed web app,
// the address bar of a tab, the tab strip of a desktop browser. The page starts with Trustme Dark's colour (index.html, the
// manifest) and, for a person who chose Trustme Light, with its colour (static/trustme-theme.js); this keeps the page's
// `theme-color` and `color-scheme` on the app's surface when a theme is chosen. The app runs in an iframe of the page,
// same origin, so it reaches the page's `<head>` through `parent`.
import { effect } from "nsh";
import { registerOverlay } from "../../app";
import { appearanceSettings } from "../../ui/appearance";
import { themeColors, themeScheme } from "../../ui/appearance/theme";

/** The part of the page's document that `paintBars` reads. */
export interface BarsPage {
  querySelector(selector: string): { setAttribute(name: string, value: string): void } | null;
}

/** The page's document, from the app's iframe; null when there is none (a headless run) or the page is not reachable. */
export function pageDocument(): BarsPage | null {
  try {
    return (globalThis as { parent?: { document?: BarsPage } }).parent?.document ?? null;
  } catch {
    return null;
  }
}

/** Sets the page's `theme-color` to `surface` and its `color-scheme` to `scheme`. */
export function paintBars(page: BarsPage | null, surface: string, scheme: "light" | "dark"): void {
  page?.querySelector('meta[name="theme-color"]')?.setAttribute("content", surface);
  page?.querySelector('meta[name="color-scheme"]')?.setAttribute("content", scheme);
}

function PageColor() {
  effect(() => {
    const theme = appearanceSettings().theme;
    paintBars(pageDocument(), themeColors(theme).surface0, themeScheme(theme));
  });
  return null;
}

/** Keeps the browser's bars on the app's surface, in the overlay layer (registerTrustme, in a browser only). */
export function registerPageColor(): () => void {
  return registerOverlay(() => <PageColor />);
}
