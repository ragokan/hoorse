// The system feature: the local daemon (local-daemon/: the Mac app runs it while open), session
// notifications and the Dock badge, open in editor / reveal in Finder, and Settings › Notifications.
// `registerSystemFeature()` registers the page, the background service (notifications, the Dock badge),
// the app-wide add host dialogs (an overlay), and, given the Mac's `hoorse-local-daemon` nshm, the local
// daemon as desktop/src/main.ts runs it: started or adopted at launch when "Run the local daemon while
// Hoorse is open" is on, its status pushed to the app (LocalDaemonListener), and the daemon this app
// started stopped on quit.
import { signal } from "nsh";
import { CoreContext, type Core } from "../../core";
import {
  appActivelyVisible,
  appVisible,
  onQuitRequest,
  openRoute,
  registerOverlay,
  registerService,
  registerSettingsPage,
  route,
  settingsPage,
} from "../../app";
import { AddHostDialogs } from "../hosts/add-host";
import { LocalDaemonListener } from "./local-daemon/local-daemon-listener";
import {
  configureLocalDaemonSystem,
  getLocalDaemon,
  localDaemonAvailable,
  mayOwnLocalDaemon,
  startLocalDaemonIfEnabled,
  type LocalDaemonSystem,
} from "./local-daemon/local-daemon-native";
import { useClientPresence, useSessionNotifications, type NotificationTarget } from "./notifications";
import { NotificationsPage } from "./NotificationsPage";

export * from "./local-daemon";
export * from "./notifications";
export { NotificationsPage, readNotificationPermission } from "./NotificationsPage";
export * from "./open";

/** The session on screen while the app is actively visible (session-context.tsx `focusedSessionID`). */
export function focusedSession(): NotificationTarget | null {
  if (!appActivelyVisible()) return null;
  const r = route();
  return r.kind === "session" ? { hostId: r.hostId, sessionId: r.sessionId } : null;
}

function openSession(target: NotificationTarget): void {
  openRoute({ kind: "session", hostId: target.hostId, sessionId: target.sessionId });
}

/** Whether `registerSystemFeature` runs the services (then `SystemServices` adds nothing). */
const servicesRegistered = signal(false);

function Notifications(props: { core: Core | null | undefined }) {
  const core = props.core;
  if (core) useClientPresence({ core, focused: focusedSession, visible: appVisible });
  if (core) useSessionNotifications({ core, focused: focusedSession, open: openSession });
  return null;
}

/**
 * The registered background service: notifications and the Dock badge. The Core is a prop, not
 * the context: services render outside the window content, whose Provider swaps on a reload
 * after the new registrations mount, so a context read here would keep the disposed Core.
 */
function SystemService(props: { core: Core | undefined }) {
  return <Notifications core={props.core} />;
}

/**
 * Back-compat for apps that render it (dev/FixtureApp, test apps): the notifications, the Dock badge
 * and the app-wide add host dialogs, only while `registerSystemFeature` hasn't registered them, so
 * nothing runs twice.
 */
export function SystemServices() {
  const core = CoreContext();
  return (
    <If when={!servicesRegistered()}>
      <Notifications core={core} />
      <AddHostDialogs global />
    </If>
  );
}

/**
 * main.ts `closeAllTransportSessions`: the connections main carries to this Mac's daemon close before
 * it stops (local-transport.ts: the app's sockets to the local daemon, not its remote hosts'). Here
 * that is the local host's link, and a saved host that is this Mac's daemon (`isLocal()`).
 */
function closeLocalDaemonConnections(core: Core | undefined): void {
  for (const host of core?.hosts() ?? []) {
    if (host.entry().kind === "local" || host.isLocal()) void host.link.close().catch(() => {});
  }
}

/**
 * main.ts, for the local daemon: the controller over the Mac's system, the start at launch when the
 * setting is on (the window opens alongside; the listener retries the host once the daemon is up),
 * and the quit that stops the daemon this app started. Returns the removers.
 */
function installLocalDaemon(localDaemon: LocalDaemonSystem, core: Core | undefined): (() => void)[] {
  configureLocalDaemonSystem(localDaemon);
  if (!localDaemonAvailable()) return [() => configureLocalDaemonSystem(null)];
  // main.ts `void ensureLoginShellEnv()` at load: the controller is made once it arrives.
  void getLocalDaemon().catch((error) => console.error("[local-daemon] setup failed", error));
  void startLocalDaemonIfEnabled().catch((error) => {
    console.error("[local-daemon] start at launch failed", error);
  });
  return [
    registerService(() => <LocalDaemonListener core={core} />),
    onQuitRequest(async () => (await getLocalDaemon()).stopOwned(), {
      holds: mayOwnLocalDaemon,
      closeTransports: () => closeLocalDaemonConnections(core),
    }),
    () => configureLocalDaemonSystem(null),
  ];
}

let removers: (() => void)[] | null = null;

export interface SystemFeatureOptions {
  /**
   * The Mac app's `hoorse-local-daemon` nshm (`loadNativeModules()`; the fake Mac in headless runs):
   * the local daemon runs while the app is open, as Settings › Saved hosts › Local daemon says.
   * Without it (iOS, Android, the web, the fixture apps) there is no local daemon to run.
   */
  localDaemon?: LocalDaemonSystem | null;
  /** The app's Core: its connections close before a quit stops the daemon. */
  core?: Core;
}

/**
 * Registers Settings › Notifications, the background service, the app-wide add host dialogs and,
 * given `localDaemon`, the local daemon (installLocalDaemon). Returns a remover.
 */
export function registerSystemFeature(options: SystemFeatureOptions = {}): () => void {
  if (removers) return uninstallSystem;
  const base = settingsPage("notifications");
  removers = [
    ...(base ? [registerSettingsPage({ ...base, render: () => <NotificationsPage /> })] : []),
    registerService(() => <SystemService core={options.core} />),
    registerOverlay(() => <AddHostDialogs global />),
    ...(options.localDaemon ? installLocalDaemon(options.localDaemon, options.core) : []),
  ];
  servicesRegistered.set(true);
  return uninstallSystem;
}

export function uninstallSystem(): void {
  for (const remove of (removers ?? []).reverse()) remove();
  removers = null;
  servicesRegistered.set(false);
}
