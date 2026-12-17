// The local daemon the Mac app runs while it is open (README.md "The local daemon"): the controller and
// its system (local-daemon-native.ts, desktop/src/daemon), the app's view of it and Settings › Saved
// hosts › Local daemon (desktop/local-daemon).
export { getLocalDaemon, type LocalDaemonSystem } from "./local-daemon-native";
