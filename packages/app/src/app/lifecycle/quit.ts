// Quitting on NSH's quit request. While anyone has joined (`onQuitRequest`), ⌘Q, the Quit item, the
// Dock's Quit and the system ending the session (log out, restart, shut down: `setQuitRequestOptions({
// system: true })`) reach the lifecycle, which holds the quit: when a participant may have work
// (`holds`) the windows hide, the connections close, every cleanup runs at once (stop the daemon
// this app started) up to QUIT_DEADLINE_MS, and the app quits; otherwise the app quits at once.
// OpenCode is the user's shared service: quitting Hoorse leaves it and its sessions running, so
// there is nothing to confirm.
// Nothing listens while no one joined, so the platform's own quit stays as it is.
//
// NSH keeps no window caches to save, so there is no flush to wait for; `Application.quit()` is both
// `app.exit(0)` and `app.quit()` (it never asks again); and an NSH app gets no SIGHUP, SIGINT or
// SIGTERM to quit on.
import { Application, windows } from "nsh/desktop";
import { desktopWindows } from "../window/windowless";

/**
 * How long the cleanups may take before the app quits anyway (main.ts LOCAL_DAEMON_STOP_DEADLINE_MS):
 * above the CLI's own 15 s stop deadline plus its exit, so the CLI normally reports first.
 */
export const QUIT_DEADLINE_MS = 22_000;

/**
 * Runs while the windows are hidden, with the other participants' at the same time: stop work the
 * app owns (the daemon this app started). The app quits when all settle or after QUIT_DEADLINE_MS. A
 * rejection is logged; the quit goes on.
 */
export type QuitParticipant = () => unknown;

export interface QuitParticipantOptions {
  /**
   * Synchronous, asked as the quit arrives: whether this participant may have work to stop
   * (main.ts `mayOwnLocalDaemon`). Default: always. When none does, the app quits at once.
   */
  holds?: () => boolean;
  /** Closes the connections a stop would cut (main.ts `closeAllTransportSessions`), before any cleanup runs. */
  closeTransports?: () => void;
}

type Phase = "idle" | "stopping";

interface Entry {
  cleanup: QuitParticipant;
  holds: () => boolean;
  closeTransports?: () => void;
}

const participants: Entry[] = [];
let stopListening: (() => void) | null = null;
let phase: Phase = "idle";
let then: "quit" | "restart" = "quit";

/** Where the quit is (`idle` while none runs). */
export function quitPhase(): Phase {
  return phase;
}

function hideWindows(): void {
  for (const win of windows()) {
    try {
      win.hide();
    } catch {
      // A window closing on its own.
    }
  }
}

function finish(): void {
  if (then === "restart") Application.restart();
  else Application.quit();
}

/** A quit under way: a request that comes meanwhile waits for it (the single re-entry guard). */
let quitting = false;

function deadline(ms: number): Promise<never> {
  return new Promise((_resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Daemon stop exceeded ${ms} ms`)), ms);
    (timer as { unref?: () => void }).unref?.();
  });
}

function closeTransports(): void {
  for (const entry of participants.slice()) {
    try {
      entry.closeTransports?.();
    } catch (error) {
      console.error("[quit] closing the connections failed:", error);
    }
  }
}

function runCleanups(): Promise<unknown> {
  return Promise.allSettled(
    participants.slice().map(async (entry) => {
      try {
        await entry.cleanup();
      } catch (error) {
        console.error("[quit] a cleanup failed:", error);
      }
    }),
  );
}

/**
 * Stops the work the app owns (the daemon it started) while the windows are hidden, then quits: the
 * cleanups run up to QUIT_DEADLINE_MS. Without a participant that holds, the app quits at once.
 */
async function quitAfterCleanups(owns: boolean): Promise<void> {
  if (!owns) {
    // Reset, so a quit that does not end the app can be asked for again.
    quitting = false;
    finish();
    return;
  }
  hideWindows();
  closeTransports();
  try {
    await Promise.race([runCleanups(), deadline(QUIT_DEADLINE_MS)]);
  } catch (error) {
    console.error("[local-daemon] stopping the daemon on quit failed", error);
  }
  finish();
}

function handleQuitRequest(): void {
  phase = "stopping";
  // NSH holds the quit until `Application.quit()`: nothing to prevent.
  if (quitting) return;
  quitting = true;
  void quitAfterCleanups(participants.some((entry) => entry.holds()));
}

/**
 * Joins the app's quit with a cleanup. Returns the function that leaves. While anyone has joined,
 * ⌘Q, the Quit item and the system ending the session no longer quit at once: the lifecycle runs.
 * `Application.quit()` and `Application.restart()` don't; `Application.on("quit")` is the
 * last-moment cleanup for those (200 ms in all, it cannot wait for a daemon).
 */
export function onQuitRequest(participant: QuitParticipant, options: QuitParticipantOptions = {}): () => void {
  const entry: Entry = { cleanup: () => participant(), holds: options.holds ?? (() => true), closeTransports: options.closeTransports };
  participants.push(entry);
  // In a browser the quit request is the page going away, which a listener turns into the browser's
  // "Leave site?" question: nothing to stop there (the daemon isn't ours), so no listener.
  // iOS and Android: the system ends the app; there is no quit request to hold.
  if (desktopWindows && !stopListening) {
    Application.setQuitRequestOptions({ system: true });
    stopListening = Application.on("quitRequest", handleQuitRequest);
  }
  let left = false;
  return () => {
    if (left) return;
    left = true;
    const at = participants.indexOf(entry);
    if (at >= 0) participants.splice(at, 1);
    if (participants.length === 0 && stopListening && phase === "idle") {
      stopListening();
      stopListening = null;
      Application.setQuitRequestOptions({ system: false });
    }
  };
}

/**
 * Quits the way the user's ⌘Q does, cleanups first (a Quit button, "Restart to update" with
 * `{ restart: true }`). Resolves false when a quit already runs.
 */
export async function requestQuit(options: { restart?: boolean } = {}): Promise<boolean> {
  if (phase !== "idle") return false;
  then = options.restart ? "restart" : "quit";
  handleQuitRequest();
  return true;
}
