// The route store: the app's current route, its back history and the last route kept across
// launches. A back stack over this app's flat route set, plus the startup restore and the
// startup redirect.
import { batch, cleanup, computed, effect, signal, untracked } from "nsh";
import { trustme } from "#trustme";
import { shellHosts } from "../hosts";
import { isCompact } from "../platform/form-factor";
import { configureConfirmRoute } from "../../ui";
import { readJson, STORAGE_KEYS, writeJson } from "../storage";
import {
  lastSessionSelection,
  rememberSelectionForRoute,
  routeForSelection,
  type LastSessionSelection,
} from "./last-session-selection";
import {
  DEFAULT_SETTINGS_PAGE,
  SETTINGS_ROOT_PAGE,
  isSettingsRoute,
  normalizeSettingsRoute,
  parseRoute,
  routePath,
  type Route,
  routeHostId,
  sameRoute,
} from "./routes";

const HISTORY_LIMIT = 100;
/** Trustme opens on its Dashboard; Hoorse's first host opens New session. */
const TRUSTME_HOME = trustme !== null;

export interface NavigateOptions {
  /** Replace the current entry instead of pushing one (redirects). */
  replace?: boolean;
  /** Recovery of an invalid restored route keeps the sidebar as the user left it. */
  startupReplacement?: boolean;
  /** A compact drawer stays open over the destination (archive exit from the sidebar). */
  keepDrawer?: boolean;
}

/**
 * Where closing Settings lands (settingsCloseAction): `settings.close` (`closeSettings` +
 * `toggleSettings`) pops the stack on the compact layout (`router.back()`); wide it replaces Settings with the
 * remembered last session (`navigateToLastSession`), so closing returns to the session the user was on, not to
 * whatever preceded Settings in history. With no remembered session it re-resolves the startup route
 * instead of stranding on the splash: the startup resolver root
 * registered (`configureStartupHostIds`) runs again.
 */
export type SettingsCloseAction =
  | { kind: "back" }
  | { kind: "route"; route: Route }
  | { kind: "startup" };

/**
 * Where closing Settings lands (the pure half of `closeSettings`): compact pops the stack when
 * it can; otherwise the remembered last session replaces Settings; with none, startup resolves.
 */
export function settingsCloseAction(
  compact: boolean,
  canGoBackNow: boolean,
  selection: LastSessionSelection | null,
): SettingsCloseAction {
  if (compact && canGoBackNow) return { kind: "back" };
  if (selection) return { kind: "route", route: routeForSelection(selection) };
  return { kind: "startup" };
}

// ── The router ──────────────────────────────────────────────────────────────────────────────────

/** The history, oldest first; its last entry is the current route. Back pops it: there is no forward history. */
const entries = signal<readonly Route[]>([{ kind: "startup" }]);
const current = computed<Route>(() => entries()[entries().length - 1]!);
const restoredRoute = signal<Route | null>(null);
let startupReplacement: { from: Route; to: Route } | null = null;
let keptDrawer: { from: Route; to: Route } | null = null;

// A confirm is answered "no" when the user leaves the page it was asked on (ui/controls/dialog.tsx).
configureConfirmRoute(() => routePath(route()));

/** The current route (reactive). */
export function route(): Route {
  return current();
}

export function canGoBack(): boolean {
  return entries().length > 1;
}

/** The history, oldest first, ending at the current route (reactive; tests and debugging). */
export function history(): readonly Route[] {
  return entries();
}

/**
 * Makes `list` the history. The route it ends at, a live session or New session, is the selection to reopen
 * (last-session-selection.ts): remembered here with the history, not by an effect that follows the route.
 */
function setEntries(list: readonly Route[]): void {
  batch(() => {
    entries.set(list);
    const shown = list[list.length - 1];
    if (shown) rememberSelectionForRoute(shown);
  });
}

/** Shows `to`. Pushes a history entry unless `replace`; going to the current route does nothing. */
export function navigate(target: Route, options: NavigateOptions = {}): void {
  // An old Settings link still opens the page its section moved to.
  const to = normalizeSettingsRoute(target);
  const from = route();
  if (sameRoute(from, to)) return;
  const restored = untracked(restoredRoute);
  startupReplacement = options.replace && options.startupReplacement && from === restored ? { from, to } : null;
  keptDrawer = options.replace && options.keepDrawer ? { from, to } : null;
  batch(() => {
    if (restored && to !== restored) restoredRoute.set(null);
    const list = entries();
    setEntries(options.replace ? [...list.slice(0, -1), to] : [...list, to].slice(-HISTORY_LIMIT));
  });
}

export function back(): boolean {
  const list = entries();
  if (list.length < 2) return false;
  setEntries(list.slice(0, -1));
  return true;
}

/** Where the current stack starts in `list`: the first entry of the settings run on Settings, else 0. */
function stackStart(list: readonly Route[]): number {
  let at = list.length - 1;
  if (!isSettingsRoute(list[at]!)) return 0;
  while (at > 0 && isSettingsRoute(list[at - 1]!)) at--;
  return at;
}

/** The current stack's entries, oldest first, ending at the current route (reactive). */
export function stack(): readonly Route[] {
  const list = entries();
  return list.slice(stackStart(list));
}

/** Pops `count` entries off the current stack (never past its first). */
export function dismiss(count = 1): void {
  const list = entries();
  setEntries(list.slice(0, Math.max(stackStart(list) + 1, list.length - Math.max(0, count))));
}

/** Pops to the first entry of the current stack. */
export function dismissAll(): void {
  dismiss(entries().length);
}

/** Pops back to the newest earlier entry of the current stack that is `target`, else replaces the current one. */
export function dismissTo(target: Route): void {
  const to = normalizeSettingsRoute(target);
  const list = entries();
  for (let i = list.length - 2; i >= stackStart(list); i--) {
    if (sameRoute(list[i]!, to)) {
      setEntries(list.slice(0, i + 1));
      return;
    }
  }
  navigate(to, { replace: true });
}

export function toggleSettings(page?: string): void {
  if (isSettingsRoute(route())) closeSettings();
  else navigate({ kind: "settings", page: page ?? (isCompact() ? SETTINGS_ROOT_PAGE : DEFAULT_SETTINGS_PAGE) });
}

export function closeSettings(): void {
  if (!isSettingsRoute(route())) return;
  const action = settingsCloseAction(isCompact(), canGoBack(), lastSessionSelection());
  if (action.kind === "back") {
    back();
    return;
  }
  if (action.kind === "route") {
    navigate(action.route, { replace: true });
    return;
  }
  navigate({ kind: "startup" }, { replace: true });
  const warn = (error: unknown) => console.warn("Could not resolve the startup route after closing Settings", error);
  void startNavigation(startupHostIds).catch(warn);
}

/** Whether `to` replaced `from`, the restored route, as a recovery (`NavigateOptions.startupReplacement`). */
export function isStartupReplacement(from: Route, to: Route): boolean {
  return startupReplacement?.from === from && startupReplacement.to === to;
}

/** Whether `to` replaced `from` with the compact drawer left open (`NavigateOptions.keepDrawer`). */
export function keepsMobileDrawer(from: Route, to: Route): boolean {
  return keptDrawer?.from === from && keptDrawer.to === to;
}

/**
 * The route chosen at startup, until navigation supersedes it. SessionScreen uses this to wait for the fresh
 * catalog before leaving an archived session restored at launch.
 */
export function startupRestoredRoute(): Route | null {
  return restoredRoute();
}

/** Back to a fresh history at `start` (tests). */
export function resetNavigation(start: Route = { kind: "startup" }): void {
  startupReplacement = null;
  keptDrawer = null;
  batch(() => {
    restoredRoute.set(null);
    entries.set([start]);
  });
}

// ── Last route ──────────────────────────────────────────────────────────────────────────────────

/**
 * Routes worth reopening at launch. Settings, Welcome and the startup splash are not, nor History's
 * read-only open of an archived session (`archived`): Settings return and the next launch keep the
 * last live one (`useRememberSessionRoute`).
 */
export function isRestorableRoute(r: Route): boolean {
  return (
    (r.kind === "session" && !r.archived) ||
    r.kind === "new" ||
    r.kind === "folder" ||
    r.kind === "host-automations" ||
    r.kind === "history" ||
    r.kind === "dashboard" ||
    r.kind === "automations" ||
    r.kind === "machine" ||
    r.kind === "board"
  );
}

/**
 * The form of `r` saved as the last route: an archived session as the live one, and the Board without its open item
 * (a launch never opens on an item's sheet).
 */
export function lastRouteForm(r: Route): Route {
  if (r.kind === "session" && r.archived) return { kind: "session", hostId: r.hostId, sessionId: r.sessionId };
  if (r.kind === "board" && r.item) {
    const { item: _item, ...rest } = r;
    return rest;
  }
  return r;
}

/**
 * Where the app opens: the last route when its host still exists, else New
 * Session on the first host, else Welcome.
 */
export function resolveStartupRoute(input: { lastRoute: Route | null; hostIds: readonly string[] }): Route {
  const last = input.lastRoute;
  if (last && isRestorableRoute(last)) {
    const hostId = routeHostId(last);
    if (hostId === null ? input.hostIds.length > 0 : input.hostIds.includes(hostId)) return last;
  }
  const first = input.hostIds[0];
  if (first && TRUSTME_HOME) return { kind: "dashboard" };
  return first ? { kind: "new", hostId: first } : { kind: "welcome" };
}

/**
 * Saves `r` as the last route now. The session screen calls it when an archived open goes live
 * (an Unarchive) and when an archive exit leaves for a new session: it is remembered once it is
 * live, while the route keeps `?archived=1`. An archived session route is saved as the live one;
 * a route launch doesn't reopen (`isRestorableRoute`) is not saved.
 */
export function rememberLastRoute(r: Route): void {
  const live = lastRouteForm(r);
  if (isRestorableRoute(live)) {
    void writeJson(STORAGE_KEYS.lastRoute, live);
    rememberSelectionForRoute(live);
  }
}

let persisting = false;

/**
 * Saves each restorable route as the last route. Call once, inside a component (it owns the effect).
 */
export function persistLastRoute(): void {
  if (persisting) return;
  persisting = true;
  cleanup(() => (persisting = false));
  effect(() => {
    const shown = route();
    // An archived open is not restorable, so this only drops the Board's open item. The selection to reopen is
    // remembered where the history changes (`setEntries`), not here.
    if (isRestorableRoute(shown)) void writeJson(STORAGE_KEYS.lastRoute, lastRouteForm(shown));
  });
}

type StartupHostIds = () => Promise<readonly string[]> | readonly string[];

/** The startup resolver root registered, for re-resolving after Settings closes to `/`. */
let startupHostIds: StartupHostIds = () => [];

/** Registers the startup resolver (root's `startShell`), for `closeSettings`' startup fallback. */
export function configureStartupHostIds(hostIds: StartupHostIds): void {
  startupHostIds = hostIds;
}

/**
 * Leaves the startup route for where the app should open. `hostIds` resolves once
 * the saved hosts are known (the Core's `registry.ready`). Does nothing when the user already
 * navigated.
 */
export async function startNavigation(hostIds: () => Promise<readonly string[]> | readonly string[]): Promise<Route> {
  const [saved, ids] = await Promise.all([readJson(STORAGE_KEYS.lastRoute), Promise.resolve(hostIds())]);
  const target = resolveStartupRoute({ lastRoute: parseRoute(saved), hostIds: ids });
  if (route().kind === "startup") {
    batch(() => {
      restoredRoute.set(target);
      navigate(target, { replace: true });
    });
  }
  return target;
}

/**
 * Where a screen that used to land on History goes (Welcome once a host is online, a host just added, a folder that
 * closed, a session that is not there): New session on `hostId` (the host the screen is about), else on the first
 * online host, else Welcome until one is online.
 */
export function landingRoute(hostId?: string): Route {
  const id = hostId ?? shellHosts().firstOnlineHostId();
  return id ? { kind: "new", hostId: id } : { kind: "welcome" };
}
