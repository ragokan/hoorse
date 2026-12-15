// The local daemon the Mac app runs while it is open (README.md "The local daemon"): the controller and
// its system (local-daemon-native.ts, desktop/src/daemon), the app's view of it and Settings › Saved
// hosts › Local daemon (desktop/local-daemon).
export {
  applyRunWhileOpen,
  configureLocalDaemonSystem,
  getDesktopSettingsStore,
  getLocalDaemon,
  invokeDesktopCommand,
  localDaemonAvailable,
  mayOwnLocalDaemon,
  onLocalDaemonStatus,
  startLocalDaemonFromSettings,
  startLocalDaemonIfEnabled,
  type LocalDaemonSystem,
} from "./local-daemon-native";
export {
  isStrayDaemon,
  parseLocalDaemonStatus,
  setLocalDaemonStatusData,
  startLocalDaemon,
  useLocalDaemonReportedId,
  useLocalDaemonStatus,
  type LocalDaemonStatus,
} from "./local-daemon-status";
export { describeReachability, type ReachabilityRow } from "./local-daemon-reachability";
export { describeStatus, LAUNCHD_COMMANDS, LocalDaemonSection } from "./LocalDaemonSection";
export { LocalDaemonListener } from "./local-daemon-listener";
export { useDesktopSettings } from "./desktop-settings-ui";
export { useLocalDaemonServerId } from "./use-is-local-daemon";
