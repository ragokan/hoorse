// The app's root: the Core, the shell's services (keymap, menu, stores, startup routing, deep links)
// and the main window holding the appearance provider and the three-column shell.
import { stat } from "fs/promises";
import { cleanup, effect, signal, untracked, UrlScheme, View, type JSX } from "nsh";
import { createNavStack, NavPage, NavStack } from "nsh/base";
import { Application } from "nsh/desktop";
import { BackHandler } from "nsh/mobile";
import { isAndroid } from "./platform/form-factor";
import { leaveApp, systemBacksTask } from "./platform/leave-app";
import { CoreContext, noteInteraction, type Core } from "../core";
import { AppearanceProvider } from "../ui/appearance";
import { ActionKeymap } from "./actions/registry";
import { registerShellActions } from "./actions/shell-actions";
import { coreHostsSource } from "./core-hosts";
import { configureAppReload, reloadApp, reloadGeneration } from "./lifecycle/reload";
import { RootErrorBoundary, WindowErrorBoundary } from "./root-error-boundary";
import { configureHosts, folderOpenDeps, hostIdForServerId, registryLoaded, shellHosts, type ShellHosts } from "./hosts";
import { sidebarPresentation } from "./layout/panel-state";
import { AppShell } from "./layout/Shell";
import { ServiceLayer } from "./layout/slots";
import { dismissMobileAgentList, showMobileAgentList } from "./layout/mobile-panels";
// The window's installs (last-route persistence, host retry, side-panel handoff, saved stores)
// live in AppWindow's WindowContent.
import {
  lastSessionSelection,
  lastSessionSelectionHydrated,
  lastSessionSelectionStore,
  reconcileLastSessionSelection,
  type LastSessionCatalogEntry,
} from "./navigation/last-session-selection";
import { configureStartupHostIds, navigate, route, startNavigation } from "./navigation/router";
// Registers the Open in Zed button as WorkspaceHeaderEditorSlot's default, before any feature registers.
import "./headers/editor-buttons";
import { parseBoardDeepLink, parseSessionDeepLink, type RouteOf, type SessionDeepLinkTarget } from "./navigation/routes";
import { registerSidePanelScopeResolver } from "./panels/active";
import { installFallbackScreens } from "./screens/placeholders";
import { loadDeviceSettings } from "./settings/device-settings";
import { AppWindow, showMainWindow } from "./window/AppWindow";
import type { Route } from "./navigation/routes";
import { desktopWindows } from "./window/windowless";
import { ApplicationMenu } from "./window/menu";
import { modifierTrackingProps } from "./input/modifiers";

// Session deep links: a link whose host cannot be named yet — the saved hosts have not loaded, or
// the host is saved but has never connected so nothing carries its serverId — waits in a pending
// queue and opens when it can be named (live link or saved entry), instead of being dropped. The queue
// is bounded: a repeated link replaces its twin, and the oldest gives way past the bound.
const MAX_PENDING_DEEP_LINKS = 16;
/** A queued link older than this is dropped, never delivered (its host may be added much later). */
const DEEP_LINK_TTL_MS = 5 * 60_000;
const pendingDeepLinks: { target: SessionDeepLinkTarget; enqueuedAt: number }[] = [];
/** Bumped whenever the queue changes, so the flush effect follows what the queued links wait for. */
const pendingDeepLinksVersion = signal(0);
const bumpPendingDeepLinks = () => pendingDeepLinksVersion.set(untracked(pendingDeepLinksVersion) + 1);

/** How many session links are waiting for their host to be named (tests). */
export function pendingDeepLinkCount(): number {
  return pendingDeepLinks.length;
}

/** Drops every queued link (tests). */
export function clearPendingDeepLinks(): void {
  pendingDeepLinks.length = 0;
  pendingBoard = null;
  bumpPendingDeepLinks();
}

/** Shows `target` in the window a link, a notification or a folder lands in, bringing it back when it is closed. */
export function openRoute(target: Route): void {
  showMainWindow();
  navigate(target);
}

function deliverDeepLink(target: SessionDeepLinkTarget): boolean {
  const hostId = hostIdForServerId(target.serverId);
  if (!hostId) return false;
  dismissMobileAgentList();
  openRoute({ kind: "session", hostId, sessionId: target.sessionID });
  return true;
}

/**
 * Opens every queued link whose host can now be named; the rest keep waiting. Links queued
 * longer than the TTL are dropped first (`now` is injectable for tests).
 */
export function flushPendingDeepLinks(now: number = Date.now()): void {
  if (pendingDeepLinks.length === 0) return;
  const before = pendingDeepLinks.length;
  const waiting = pendingDeepLinks
    .filter((entry) => now - entry.enqueuedAt <= DEEP_LINK_TTL_MS)
    .filter((entry) => !deliverDeepLink(entry.target));
  pendingDeepLinks.length = 0;
  pendingDeepLinks.push(...waiting);
  if (waiting.length !== before) bumpPendingDeepLinks();
}

/** Opens `target` now, or queues it until its host can be named (the queue above). Notification presses use it too. */
export function openSessionTarget(target: SessionDeepLinkTarget): void {
  if (deliverDeepLink(target)) return;
  const twin = pendingDeepLinks.findIndex(
    (queued) => queued.target.serverId === target.serverId && queued.target.sessionID === target.sessionID,
  );
  if (twin >= 0) pendingDeepLinks.splice(twin, 1);
  if (pendingDeepLinks.length >= MAX_PENDING_DEEP_LINKS) pendingDeepLinks.shift();
  pendingDeepLinks.push({ target, enqueuedAt: Date.now() });
  bumpPendingDeepLinks();
}

/**
 * Opens a `hoorse://h/<serverId>/s/<sessionID>` link.
 * True when the link was delivered or queued for its host; false for a link that is not a
 * session link at all.
 */
export function openSessionDeepLink(url: string): boolean {
  const target = parseSessionDeepLink(url);
  if (!target) return false;
  openSessionTarget(target);
  return true;
}

// Board links and alerts (`hoorse://board?item=…`, a Board push or desktop alert). The Board's route names no host;
// like a notification tap (docs/notifications.md, Native delivery) it waits until the saved hosts have loaded and the
// startup route has settled, so the route startup restores stays under it for Back. The latest one waiting wins.
let pendingBoard: RouteOf<"board"> | null = null;

function boardReady(): boolean {
  return shellHosts().registryLoaded() && route().kind !== "startup";
}

function deliverBoard(target: RouteOf<"board">): void {
  pendingBoard = null;
  dismissMobileAgentList();
  openRoute(target);
}

/** Opens `target` now or once startup settles: the Board's item page beside the list on wide, its sheet over the list on the phone. */
export function openBoardRoute(target: RouteOf<"board">): void {
  if (untracked(boardReady)) {
    deliverBoard(target);
    return;
  }
  pendingBoard = target;
  bumpPendingDeepLinks();
}

/** Opens the Board link or alert waiting for startup, once it has settled. */
export function flushPendingBoard(): void {
  if (pendingBoard && boardReady()) deliverBoard(pendingBoard);
}

/** Opens a `hoorse://board?…` link; false for a link that is not a Board link. */
export function openBoardDeepLink(url: string): boolean {
  const target = parseBoardDeepLink(url);
  if (!target) return false;
  openBoardRoute(target);
  return true;
}

// Folders the system opened the app with (`open -a Hoorse /path` cold, or again while it runs:
// Application's openFiles, which needs the folder file type nsh.json declares). Like the default
// app's FolderOpenListener, the folder waits until the saved hosts have loaded and the startup
// route has settled, then the registered handler (the host chooser → new session in the folder)
// or the shell's fallback takes it. Only directories are projects; a file path is ignored, as
// the default's argv parse requires an existing directory.
let pendingOpenFolder: string | null = null;

async function defaultIsDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Hands every settled pending folder to its handler (or the fallback); the rest keep waiting. The
 * folder opens in the one window, brought back when it is closed (the launch folder and a later
 * one, from Finder or `open -a`, alike).
 */
export function flushPendingOpenFolder(): void {
  const path = pendingOpenFolder;
  if (!path) return;
  const hosts = shellHosts();
  if (!hosts.registryLoaded() || route().kind === "startup") return;
  pendingOpenFolder = null;
  const deps = folderOpenDeps();
  if (deps?.openFolder) {
    deps.openFolder(path, openRoute);
    return;
  }
  const local = hosts.hostIds().find((hostId) => hosts.isLocalHost?.(hostId));
  const hostId = local ?? (hosts.hostIds().length === 1 ? hosts.hostIds()[0] : null);
  if (hostId) openRoute({ kind: "new", hostId, folder: path });
  else openRoute({ kind: "open-project" });
}

/**
 * A folder the system opened the app with. True when it is an existing directory (delivered now
 * or queued until the hosts load and the startup route settles); false for a file or a path
 * that is not absolute.
 */
export async function openFolderPath(path: string): Promise<boolean> {
  if (!path.startsWith("/")) return false;
  // The path is used as handed over (a folder name may really end in a space).
  const isDirectory = folderOpenDeps()?.isDirectory ?? defaultIsDirectory;
  if (!(await isDirectory(path))) return false;
  pendingOpenFolder = path;
  flushPendingOpenFolder();
  return true;
}

/**
 * The folders of one openFiles event, in order: the first existing directory wins (the default
 * app takes the first positional folder). True when one was taken.
 */
export async function openFolderPaths(paths: readonly string[]): Promise<boolean> {
  for (const path of paths) {
    if (await openFolderPath(path)) return true;
  }
  return false;
}

let started = false;

/**
 * Starts the shell once: fallback screens, the shell's actions, host wiring, the saved stores, the
 * startup route and deep links. `ShellServices` calls it; tests may call it with fixture hosts.
 */
export function startShell(hosts: ShellHosts): void {
  // A reload remounts the shell over a fresh Core: point the shell at its hosts again. The
  // one-time installs below (and the module state they loaded) stay made across generations.
  configureHosts(hosts);
  if (started) return;
  started = true;
  installFallbackScreens();
  registerShellActions();
  registerSidePanelScopeResolver((route) => {
    if (route.kind !== "session") return null;
    const folder = shellHosts().sessionFolder(route.hostId, route.sessionId);
    return folder ? { hostId: route.hostId, folder, sessionId: route.sessionId } : null;
  });
  void loadDeviceSettings();
  const startupHostIds = async () => {
    await hosts.ready();
    return hosts.hostIds();
  };
  // Settings closing with no remembered session re-resolves the startup route (router.ts).
  configureStartupHostIds(startupHostIds);
  void startNavigation(startupHostIds).then((startup) => {
    if (startup.kind !== "new") return;
    // Wait for the startup route to commit. A launch redirect can still replace the composer
    // in that commit; only reveal the list if the composer is still the screen underneath it.
    requestAnimationFrame(() => {
      if (untracked(route) === startup && untracked(sidebarPresentation) === "overlay") showMobileAgentList();
    });
  });
}

let reconcilingLastSession = false;

interface LastSessionSnapshot {
  serverId: string;
  isSession: boolean;
  loaded: boolean;
  hosts: readonly { id: string }[];
  hostPresent: boolean;
  catalog: LastSessionCatalogEntry[];
  ready: boolean;
}

/**
 * Reconciles the last-session selection against its host: a remembered host that is gone once the registry has
 * loaded clears the selection, for either shape (getLastSessionTarget), and a session selection's
 * parent is captured from — and an archived or deleted session moved by — its host's catalog on
 * every catalog change. Installed by ShellServices, which the shell keeps mounted while the
 * Sidebar is gone (compact Settings), so an archive there still moves the selection. Reading the
 * catalog is limited to the selected host and to a session selection: a new-session selection
 * tracks only the host list, and no selection tracks nothing.
 *
 * The gone-host clear keys on the CURRENT Core's own loaded flag (coreHostsSource keeps one per
 * Core, keyed by that Core): a Core whose registry has not loaded yet — its remote hosts join
 * the list only when HostRegistry.load() emits them at the end of the load, before ready
 * resolves (hosts/registry.ts load(), core.ts reconcile()) — reads not loaded here, so an
 * absent remote never clears. A Core swap cannot resurrect the old transient either:
 * HoorseApp's reload perform below installs the new Core as current before disposing the
 * previous one, so this effect never runs against a disposed-but-current Core's emptied list.
 */
function installLastSessionReconcile(getCore: (() => Core | undefined) | undefined): void {
  if (reconcilingLastSession) return;
  reconcilingLastSession = true;
  // A reload remounts the tree under this shell: the effect goes with its owner, so the next
  // mount re-arms it (persistLastRoute's pattern), following the Core swap through getCore.
  cleanup(() => (reconcilingLastSession = false));
  // Reads the current selection, its host list and (for a session selection on a present host)
  // that host's catalog. Called from the effect, so every read here is tracked. The loaded flag
  // is the current Core's own (see the doc above): registryLoaded() delegates to
  // coreHostsSource's per-Core flag for whichever Core get() returns now.
  function snapshot(): LastSessionSnapshot | null {
    if (!lastSessionSelectionHydrated()) return null;
    const selection = lastSessionSelection();
    if (!selection) return null;
    const loaded = registryLoaded();
    const core = getCore?.();
    const hosts = core ? core.hosts() : shellHosts().hostIds().map((id) => ({ id }));
    const hostPresent = hosts.some((host) => host.id === selection.serverId);
    const isSession = !("newSession" in selection);
    let catalog: LastSessionCatalogEntry[] = [];
    let ready = false;
    if (hostPresent && isSession) {
      const host = core?.host(selection.serverId);
      if (host) {
        const find = (id: string | undefined) =>
          id ? (host.session(id) ?? host.archivedSessions()?.find((info) => info.id === id)) : undefined;
        const session = find(selection.sessionID);
        // The remembered session and its parent are all the reconcile looks for.
        const parent = find(session?.parentID ?? selection.parentSession?.sessionID);
        catalog = [session, parent].filter((info) => info !== undefined);
        ready = host.phase() === "ready" || host.events.isSessionRemoved(selection.sessionID);
      }
    }
    return { serverId: selection.serverId, isSession, loaded, hosts, hostPresent, catalog, ready };
  }
  function apply(snap: LastSessionSnapshot): void {
    untracked(() => {
      // Capture on remember (rememberSessionRoute) and on every catalog change
      // (useRememberSessionRoute's catalog subscription), then reconcile: an archived or deleted
      // remembered session moves to its live parent or clears.
      if (snap.hostPresent && snap.isSession) {
        lastSessionSelectionStore.captureParent(snap.serverId, snap.catalog);
      }
      reconcileLastSessionSelection({ hosts: snap.hosts, registryLoaded: snap.loaded, catalog: snap.catalog, ready: snap.ready });
    });
  }
  effect(() => {
    const snap = snapshot();
    if (snap) apply(snap);
  });
}

/** The shell's window-independent services. Render once at the app root. */
export function ShellServices(props: { hosts: ShellHosts; core?: () => Core | undefined }) {
  const getCore = props.core;
  // Android's Back that nothing else consumed. Listeners run newest first, and this one is registered before any
  // other, so it runs last: the session list, the sheets and the composer's listeners get the press first
  // (MobilePanels.tsx). It leaves the app with its state kept (leaveApp, platform/leave-app.ts). It consumes every
  // press that reaches it, so NSH's own pop of a native stack never runs: the app's one native stack
  // (OrientationFrame's portraitStack) has a single page. A stack with more pages needs its own Back listener.
  // A task the home app started is left to the system instead: while any listener exists NSH keeps a Back callback in
  // the window, and with one the system plays no back-to-home animation. So this one goes once the module says the
  // home app started the activity (systemBacksTask); until it answers, and for any other start, it stays.
  if (isAndroid) {
    const off = BackHandler.on("press", () => {
      void leaveApp();
      return true;
    });
    cleanup(off);
    void systemBacksTask().then((system) => {
      if (system) off();
    });
  }
  startShell(props.hosts);
  installLastSessionReconcile(getCore);
  cleanup(
    UrlScheme.on("open", (open) => {
      if (!openSessionDeepLink(open.url)) openBoardDeepLink(open.url);
    }),
  );
  // Queued deep links and folders deliver as soon as their host can be named: the saved hosts
  // loading, a host appearing, or one connecting (its live serverId, its saved entry's).
  effect(() => {
    const loaded = shellHosts().registryLoaded();
    shellHosts().hostIds();
    shellHosts().anyHostOnline();
    route();
    // `anyHostOnline` stays true while the local host is up, so a second host connecting would not
    // wake this: read what names each queued link's host itself (its live serverId, its saved one).
    pendingDeepLinksVersion();
    for (const entry of pendingDeepLinks) hostIdForServerId(entry.target.serverId);
    if (!loaded) return;
    untracked(() => {
      flushPendingDeepLinks();
      flushPendingBoard();
      flushPendingOpenFolder();
    });
  });
  // Folders the system opened the app with, at launch (the first listener hears those that
  // launched it) or while it runs. Desktop only: a phone or tablet never receives a folder.
  if (desktopWindows) {
    cleanup(
      Application.on("openFiles", (files) => {
        void openFolderPaths(files.paths);
      }),
    );
  }
  return (
    <>
      <ActionKeymap />
      <ApplicationMenu />
    </>
  );
}

export interface HoorseAppProps {
  core: Core;
  /**
   * Makes the fresh Core a Cmd+R reload (lifecycle/reload.ts) swaps in: the entry creates it
   * and re-registers its features against it (App.tsx); the reload perform below then installs
   * it as current and disposes the previous Core. Without it a reload rebuilds the views over
   * the same Core (its stores and connections carry on).
   */
  recreateCore?: () => Core;
  /**
   * Rendered inside the shell, above the columns (dialogs a feature hosts), in the main window: it
   * unmounts while the window is closed. Services that must keep running use `registerService`.
   */
  children?: JSX.Element;
}

/** The whole app for a Core: App.tsx mounts it with `createCore()`, tests with `createFixtureCore()`. */

/**
 * Android phones and tablets stay upright (Android's `screenOrientation`): nsh.json has no Android
 * orientation key, so a single page of a stack asks for it at run time, without a header. iOS takes its
 * orientations from nsh.json (iPhone upright, iPad every way). Elsewhere the content as it is.
 */
const portraitStack = isAndroid ? createNavStack<"shell">(["shell"]) : null;
function OrientationFrame(props: { children?: JSX.Element }) {
  if (!portraitStack) return <>{props.children}</>;
  return (
    <NavStack state={portraitStack} style={{ flex: 1 }} testID="orientation-frame">
      {() => (
        <NavPage headerVisible={false} android={{ supportedOrientations: ["portrait"] }}>
          {props.children}
        </NavPage>
      )}
    </NavStack>
  );
}

export function HoorseApp(props: HoorseAppProps) {
  // Read once: a JSX prop is a getter, so `core={createFixtureCore()}` would make a new Core on every
  // read, and the shell's hosts and the features would talk to different ones.
  const firstCore = props.core;
  const recreateCore = props.recreateCore;
  // The Core the tree reads now: a reload swaps it under a stable shell and window; only the
  // window's content remounts, keyed on the generation, so every view re-reads its stores from
  // the fresh Core. The perform installs the fresh Core as current BEFORE disposing the
  // previous one (recreateCore only makes and registers it, lifecycle/reload.ts): effects
  // flushed by the disposal then read the new Core — never a disposed-but-current Core with an
  // emptied host list, the transient the last-session reconcile must not clear on.
  const currentCore = signal(firstCore);
  const hosts = coreHostsSource(() => currentCore());
  const offReload = configureAppReload(() => {
    const previous = currentCore();
    const next = recreateCore ? recreateCore() : firstCore;
    currentCore.set(next);
    if (next !== previous) previous.dispose();
  });
  cleanup(offReload);
  // The window's content tree, made when the window opens and remounted on a reload, keyed on the
  // generation. A crash in it shows the problem screen in the window and leaves the services running;
  // the root boundary below is for what the window shares with them.
  const shellContent = () => (
    <WindowErrorBoundary onReload={() => reloadApp()}>
      <Each of={[reloadGeneration()]} key={(generation) => String(generation)}>
        {() => (
          // The row's own Provider, read as the row is made: the outer binding updates after
          // the row mounts, which would hand the new tree the disposed Core.
          <CoreContext.Provider value={currentCore()}>
            <View
              class="flex-1 bg-surface0"
              onKeyDown={modifierTrackingProps.onKeyDown}
              onKeyUp={modifierTrackingProps.onKeyUp}
              onMouseMove={modifierTrackingProps.onMouseMove}
              // Background work waits while the user touches the app (core/cache/interaction.ts).
              // Capture, so a view that stops a touch's propagation still counts it;
              // a scroll is a touch the scroll view takes over, which ends in a cancel.
              onTouchStartCapture={noteInteraction}
              onTouchMoveCapture={noteInteraction}
              onTouchEndCapture={noteInteraction}
              onTouchCancelCapture={noteInteraction}
            >
              <AppearanceProvider>
                <OrientationFrame>
                  <AppShell>{props.children}</AppShell>
                </OrientationFrame>
              </AppearanceProvider>
            </View>
          </CoreContext.Provider>
        )}
      </Each>
    </WindowErrorBoundary>
  );
  return (
    <RootErrorBoundary onReload={() => reloadApp()}>
      <CoreContext.Provider value={currentCore()}>
        <ShellServices hosts={hosts} core={() => currentCore()} />
        <ServiceLayer />
        <AppWindow>{shellContent()}</AppWindow>
      </CoreContext.Provider>
    </RootErrorBoundary>
  );
}
