// The chat's sync toast: "Loading
// conversation" while a chat that hasn't shown its history yet is read, "Reconnecting" through a
// lost connection and its catch-up, "Updating messages" when reopening a chat is slow. Read it as
// `SessionTimeline.syncState(active)`.

/**
 * Why a chat is synchronizing (opencode/store.ts `SyncCause`): it opened (`open`), the stream came
 * back after a lost connection (`reconnect`) or after a window returned (`resume`), or the host
 * repaired itself after an event or a failed read (`repair`).
 */
export type SyncCause = "open" | "reconnect" | "resume" | "repair";

/** `quiet` marks a state that earns a toast only after `QUIET_TOAST_CEILING_MS`. */
export type TimelineSyncState =
  | { status: "loading" }
  | { status: "reconnecting"; quiet?: true }
  | { status: "catching_up"; ui: "status"; quiet?: true }
  | null;

export interface TimelineSyncInput {
  active: boolean;
  archived: boolean;
  /** The chat has shown its history (latched): messages, a chat this client created, or a finished read. */
  hasDisplayedHistory: boolean;
  connected: boolean;
  phase: "disconnected" | "syncing" | "ready" | "error";
  historyReady: boolean;
  upstreamDown: boolean;
  /** Why the store is, or last was, synchronizing. */
  cause: SyncCause;
  /** This client created the session, so its chat starts empty and there is nothing to catch up. */
  created: boolean;
  /** The store has confirmed this chat unchanged; the rest of the sync does not concern it. */
  verified: boolean;
}

/** The toast's words by state (sync-status.tsx `statesLabels`); `catching_up` reads "Updating messages". */
export const TIMELINE_SYNC_LABELS: Record<"reconnecting" | "updating" | "loading", string> = {
  loading: "Loading conversation",
  reconnecting: "Reconnecting",
  updating: "Updating messages",
};

/**
 * Reopening a chat checks it against the host. Most checks find nothing new, so "Updating
 * messages" waits until a check is slow enough to be worth reporting. Loading and reconnecting
 * describe a blank chat or a lost host and show at once.
 */
export const UPDATING_TOAST_DELAY_MS = 500;

/** A `quiet` state (see `resolveTimelineSyncState`) still reports one that has not finished by now. */
export const QUIET_TOAST_CEILING_MS = 3_000;

// A reconnect keeps its one "Reconnecting" toast through the catch-up that follows. Only
// opening a chat shows "Updating messages" after a short delay. A window that returns on a live
// connection, a repair the host starts on its own and a chat this client just created are quiet,
// because a check that finds nothing is not news; a stuck one still shows at the ceiling.
export function resolveTimelineSyncState(input: TimelineSyncInput): TimelineSyncState {
  if (!input.active || input.archived) return null;
  if (!input.hasDisplayedHistory)
    return input.connected && !input.upstreamDown && input.phase === "syncing" ? { status: "loading" } : null;
  if (!input.connected) return { status: "reconnecting" };
  if (input.upstreamDown || input.phase === "error") return null;
  if (input.phase === "disconnected")
    return input.cause === "resume" ? { status: "reconnecting", quiet: true } : { status: "reconnecting" };
  if (input.phase === "syncing" || !input.historyReady) {
    if (input.verified) return null;
    if (input.cause === "reconnect" && !input.created) return { status: "reconnecting" };
    const quiet = input.created || input.cause === "resume" || input.cause === "repair";
    return quiet ? { status: "catching_up", ui: "status", quiet: true } : { status: "catching_up", ui: "status" };
  }
  return null;
}
