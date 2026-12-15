// Which folder's side panel the route shows, and whether it shows as a column.
import { batch, computed, effect, signal, untracked } from "nsh";
import { focusModeActive } from "../layout/panel-state";
import { route } from "../navigation/router";
import { sameRoute, type Route } from "../navigation/routes";
import { sidePanelPresentation } from "./presentation";
import { scopeKey, setSidePanelOpen, setSidePanelSheetOpen, sidePanel, sidePanelSheetOpen, type SidePanelScope } from "./side-panel-store";

export type SidePanelScopeResolver = (route: Route) => SidePanelScope | null | undefined;

const resolvers = signal<readonly SidePanelScopeResolver[]>([
  (r) => (r.kind === "folder" ? { hostId: r.hostId, folder: r.folder, sessionId: null } : null),
]);

/**
 * Teaches the shell which folder a route belongs to (App.tsx adds the session → folder lookup through
 * the Core). Resolvers run newest first; the first non-null answer wins. Returns a remover.
 */
export function registerSidePanelScopeResolver(resolver: SidePanelScopeResolver): () => void {
  resolvers.set([...resolvers(), resolver]);
  return () => resolvers.set(resolvers().filter((r) => r !== resolver));
}

function scopeForRoute(r: Route): SidePanelScope | null {
  const list = resolvers();
  for (let i = list.length - 1; i >= 0; i--) {
    const scope = list[i]!(r);
    if (scope) return scope;
  }
  return null;
}

// One shared answer: every action's `when`, the panels and the composer ask, and a route's scope costs a session lookup
// through the Core. The same folder and session keep the same object.
const activeScope = computed(() => scopeForRoute(route()), {
  equals: (a, b) => a === b || (!!a && !!b && scopeKey(a) === scopeKey(b)),
});

/** The route's folder, or null where the route has no side panel (reactive). */
export function activeSidePanelScope(): SidePanelScope | null {
  return activeScope();
}

export { isSidePanelShowing, sidePanelPresentation, type SidePanelPresentation } from "./presentation";

/** How many screens hide the side panel now (`useSidePanelSuppressed`). */
const suppressions = signal(0);

/** A screen hides the side panel now (`useSidePanelSuppressed`), reactive. */
export function sidePanelSuppressed(): boolean {
  return suppressions() > 0;
}

/**
 * Hides the side panel column while `when` holds (default: always) and the calling component lives:
 * the folder screen's loading, missing, failed and unreachable states, which render without the side
 * panel. The panel stays open and its tabs stay;
 * it shows again when `when` turns false or the screen goes. Call it in a component body.
 */
export function useSidePanelSuppressed(when: () => boolean = () => true): void {
  const on = computed(when);
  effect(() => {
    if (!on()) return;
    suppressions.set(untracked(suppressions) + 1);
    return () => suppressions.set(untracked(suppressions) - 1);
  });
}

/** The column would show but for a screen's suppression: a scope, its panel open, no focus mode, room. */
export function sidePanelColumnWanted(): boolean {
  const scope = activeSidePanelScope();
  if (!scope || focusModeActive()) return false;
  return sidePanel(scope).open && sidePanelPresentation() === "column";
}

/** The column shows now: a scope, its panel open, no focus mode, room for a column, not suppressed. */
export function sidePanelColumnVisible(): boolean {
  return sidePanelColumnWanted() && !sidePanelSuppressed();
}

/**
 * The side panel shows as a bottom sheet now (side-panel/sheet.tsx): up where there is no room for the
 * column (every phone, iPad Split View, a narrow Mac window), not suppressed. Its own `sheetOpen`, not
 * the column's `open`; focus mode hides the column, not the sheet (isSidePanelShowing).
 */
export function sidePanelSheetVisible(): boolean {
  const scope = activeSidePanelScope();
  if (!scope || sidePanelSuppressed()) return false;
  return sidePanelPresentation() === "sheet" && sidePanelSheetOpen(scope);
}

/**
 * The workspace screen's side panel effects (screens/workspace/workspace-screen.tsx WorkspaceChatColumn),
 * installed once by the window's content:
 * - side-panel/handoff.ts useSheetColumnHandoff: crossing into the column width with the sheet up shows
 *   the column instead; crossing back shows the sheet again, but only for a column that came from a
 *   sheet (one the user opened stays hidden when the window narrows).
 * - useRouteFocusChanges: a route that stops showing puts its folder's sheet down.
 */
export function installSidePanelRouteEffects(): void {
  let fromSheet: string | null = null;
  effect(() => {
    const scope = activeSidePanelScope();
    const presentation = sidePanelPresentation();
    if (!scope) return;
    const sheetOpen = sidePanelSheetOpen(scope);
    untracked(() => {
      const key = scopeKey(scope);
      if (presentation === "column") {
        if (!sheetOpen) return;
        fromSheet = key;
        batch(() => {
          setSidePanelSheetOpen(scope, false);
          setSidePanelOpen(scope, true);
        });
        return;
      }
      const restore = fromSheet === key && sidePanel(scope).open;
      fromSheet = null;
      if (!restore) return;
      batch(() => {
        setSidePanelOpen(scope, false);
        setSidePanelSheetOpen(scope, true);
      });
    });
  });

  let shown: { route: Route; scope: SidePanelScope | null } | null = null;
  effect(() => {
    const next = route();
    untracked(() => {
      const previous = shown;
      if (previous && sameRoute(previous.route, next)) return;
      shown = { route: next, scope: scopeForRoute(next) };
      if (!previous) return;
      // Each route counts as its own screen: its handoff memory goes with it.
      fromSheet = null;
      if (previous.scope) setSidePanelSheetOpen(previous.scope, false);
    });
  });
}
