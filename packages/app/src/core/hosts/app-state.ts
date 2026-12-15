// Reconnects that follow the app and the device, over NSH's
// `lifecycle()`, `network()` and `wakeCount()`:
//
// - The app's first state, in front, is its opening: a remote host that hasn't answered reads
//   Connecting for a while (`HostConnection.appOpened`), as it does when a phone app comes back.
// - The app is visible while `lifecycle()` is "active". A hidden app
//   stops suspend detection (hidden timers are throttled and read as a suspend) and a session on a
//   backup stops checking its primary (`HostConnection.setVisible`).
// - Coming back on iOS and Android resumes every host: a connected socket is checked (replaced when
//   it has been silent a minute), an offline one dials now with its backoff started over, since a
//   socket that failed all night would otherwise wait out a five-minute retry.
// - Coming back on the desktop, which keeps running while hidden, dials the offline hosts now.
// - A wake from sleep (desktop: the lid opened with the app in front) resumes every host.
// - A network that comes back, or a route that moves (Wi-Fi to cellular), dials the offline hosts
//   now and checks the connected ones, whose socket may be gone with the old route.
//
// `appStateActions` decides; `Core.setAppState` applies it to every host; `watchAppState(core)`
// feeds it from NSH in the app's root component.
import { effect, lifecycle, network, untracked, wakeCount } from "nsh";
import { isNative } from "../../app/platform/form-factor";

export type AppLifecycle = "active" | "inactive" | "background";

/** What the app and the device say now. */
export interface AppState {
  lifecycle: AppLifecycle;
  /** `network().online`. */
  online: boolean;
  /** `network().kind`: a change while online is a new route. */
  networkKind: string;
  /** `wakeCount()`: one more after each wake from sleep. */
  wakeCount: number;
}

export type ResumeReason = "foreground" | "system_resume";
export type RetryReason = "foreground" | "network_change";

/** What every host does about a change. */
export type AppStateAction =
  | { kind: "visible"; visible: boolean }
  | { kind: "opened" }
  | { kind: "resume"; reason: ResumeReason }
  | { kind: "retry_offline"; reason: RetryReason; verifyConnected: boolean };

/** What hosts do going from `previous` (null at launch) to `next`. */
export function appStateActions(previous: AppState | null, next: AppState, native: boolean = isNative): AppStateAction[] {
  const visible = next.lifecycle === "active";
  const wasVisible = previous ? previous.lifecycle === "active" : null;
  const actions: AppStateAction[] = [];
  if (wasVisible !== visible) actions.push({ kind: "visible", visible });
  if (!previous) {
    if (visible) actions.push({ kind: "opened" });
    return actions;
  }
  const resumed = visible && wasVisible === false;
  if (resumed) {
    actions.push(native ? { kind: "resume", reason: "foreground" } : { kind: "retry_offline", reason: "foreground", verifyConnected: false });
  }
  if (next.wakeCount > previous.wakeCount && !(resumed && native)) actions.push({ kind: "resume", reason: "system_resume" });
  const networkChanged = next.online && (!previous.online || previous.networkKind !== next.networkKind);
  // A hidden phone app's sockets wait for the foreground, which resumes them all anyway.
  if (networkChanged && !resumed && (visible || !native)) {
    actions.push({ kind: "retry_offline", reason: "network_change", verifyConnected: true });
  }
  return actions;
}

/** What a host's link does about app state (`HostConnection`; fixture links skip it). */
export interface AppStateTarget {
  setVisible?(visible: boolean): void;
  /** The app opened in front: start the connecting window. */
  appOpened?(): void;
  resume?(reason: ResumeReason): void;
  retryOffline?(reason: RetryReason, options?: { verifyConnected?: boolean }): void;
}

/** Applies `actions` to one host. */
export function applyAppStateActions(target: AppStateTarget, actions: readonly AppStateAction[]): void {
  for (const action of actions) {
    if (action.kind === "visible") target.setVisible?.(action.visible);
    else if (action.kind === "opened") target.appOpened?.();
    else if (action.kind === "resume") target.resume?.(action.reason);
    else target.retryOffline?.(action.reason, { verifyConnected: action.verifyConnected });
  }
}

/** NSH's app and network state now (tracked). */
export function readAppState(): AppState {
  const link = network();
  return { lifecycle: lifecycle(), online: link.online, networkKind: link.kind, wakeCount: wakeCount() };
}

/**
 * Feeds `lifecycle()`, `network()` and `wakeCount()` to `core.setAppState`. Call it once, in the
 * body of the app's root component (beside `<CoreContext.Provider>`): the effect lives as long as
 * that component.
 */
export function watchAppState(core: { setAppState(state: AppState): void }): void {
  effect(() => {
    const state = readAppState();
    untracked(() => core.setAppState(state));
  });
}
