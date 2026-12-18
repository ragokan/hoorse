// The compact drawer and the browser's Back. A browser's Back (an installed web app's system Back, a tab's Back button)
// leaves the page unless the page has an entry above the one it is on: nsh makes one for every page pushed on a stack and
// every dialog, and the drawer is neither. While the drawer is open this pushes one, an address of the app's own (`#menu`),
// and the Back that returns to the entry under it closes the drawer instead of leaving. A drawer closed some other way (a tap
// on the page behind it, a row) takes its entry away again, so the next Back isn't a press that does nothing. The app runs in
// an iframe of the page, same origin, so it reaches the page's history through `parent`.
import { cleanup, effect, UrlScheme, untracked } from "nsh";
import { registerOverlay } from "../../app";
import { dismissMobileAgentList, mobilePanel } from "../../app/layout/mobile-panels";
import { isCompact } from "../../app/platform/form-factor";

const FRAGMENT = "#menu";

/** The part of the page's window that the drawer's entry needs. */
export interface BackPage {
  history: { back(): void };
}

/** The page's window, from the app's iframe; null when there is none (a headless run) or the page is not reachable. */
export function pageWindow(): BackPage | null {
  try {
    return (globalThis as { parent?: BackPage }).parent ?? null;
  } catch {
    return null;
  }
}

/** The app's address with the drawer's fragment in place of any other (the page's own when the app has none yet). */
export function drawerAddress(url: string | null): string {
  return (url ?? "").split("#")[0] + FRAGMENT;
}

/** The compact layout's drawer is open (only an overlay sidebar shows `agent-list`). */
function drawerOpen(): boolean {
  return isCompact() && mobilePanel().target === "agent-list";
}

function DrawerBack() {
  // Whether an entry is pushed for the drawer that is open.
  let pushed = false;
  cleanup(
    UrlScheme.on("change", (change) => {
      // The Back that returns to the entry under the drawer's: it has done its part, the entry is gone.
      if (change.reason !== "back" || !pushed) return;
      pushed = false;
      if (drawerOpen()) dismissMobileAgentList();
    }),
  );
  effect(() => {
    const open = drawerOpen();
    untracked(() => {
      if (open && !pushed) {
        pushed = true;
        UrlScheme.setUrl(drawerAddress(UrlScheme.url()), { history: "push" });
      } else if (!open && pushed) {
        pushed = false;
        pageWindow()?.history.back();
      }
    });
  });
  return null;
}

/** Gives the compact drawer a history entry while it is open (registerTrustme, in a browser only). */
export function registerDrawerBack(): () => void {
  return registerOverlay(() => <DrawerBack />);
}
