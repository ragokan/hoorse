// The client-activity tracker: what one host's heartbeat
// reports (focused session, app visibility, last activity, the completion- and Board-notifications flags)
// and when it sends (a focus or visibility change at once, otherwise on the client's 15-second
// heartbeat tick, throttled after real user activity). The daemon's push routing reads it
// (docs/notifications.md, Presence); wired per host by `useClientPresence` in notifications.ts.
export const HEARTBEAT_INTERVAL_MS = 15_000;
export const ACTIVITY_HEARTBEAT_THROTTLE_MS = 5_000;

export interface HeartbeatPayload {
  deviceType: "web" | "mobile";
  focusedSessionID?: string;
  lastActivityAt: string;
  appVisible: boolean;
  completionNotifications?: boolean;
  /** This desktop shows the Board's alerts from this host (its Board reader, with Notify on; board-alerts.ts). */
  boardNotifications?: boolean;
}

export interface HeartbeatClient {
  readonly isConnected: boolean;
  sendHeartbeat(payload: HeartbeatPayload): void;
}

export interface ClientActivityTrackerInput {
  client: HeartbeatClient;
  deviceType: "web" | "mobile";
  initialFocusedSessionID?: string | null;
  initialAppVisible: boolean;
  now: () => number;
  readSystemIdleMs?: () => Promise<number | null>;
  completionNotifications?: () => boolean;
  boardNotifications?: () => boolean;
}

export interface ClientActivityTracker {
  recordUserActivity(): void;
  maybeSendImmediateHeartbeat(): void;
  setFocusedSessionID(id: string | null): void;
  notifyAppVisibility(visible: boolean): void;
  notifySystemIdleMs(idleMs: number | null): void;
  sendHeartbeat(): void;
  sendPeriodicHeartbeat(signal?: AbortSignal): Promise<void>;
}

export function createClientActivityTracker(
  input: ClientActivityTrackerInput,
): ClientActivityTracker {
  const { client, deviceType, now } = input;
  let lastActivityAtMs = now();
  let appVisible = input.initialAppVisible;
  let focusedSessionID = input.initialFocusedSessionID ?? null;
  let lastImmediateHeartbeatAtMs = 0;

  function sendHeartbeat(): void {
    if (!client.isConnected) return;
    if (deviceType === "mobile" && appVisible) recordUserActivity();
    client.sendHeartbeat({
      deviceType,
      focusedSessionID: appVisible ? (focusedSessionID ?? undefined) : undefined,
      lastActivityAt: new Date(lastActivityAtMs).toISOString(),
      appVisible,
      ...(input.completionNotifications
        ? { completionNotifications: input.completionNotifications() }
        : {}),
      ...(input.boardNotifications ? { boardNotifications: input.boardNotifications() } : {}),
    });
  }

  function recordUserActivity(): void {
    if (deviceType === "mobile" && !appVisible) return;
    lastActivityAtMs = now();
  }

  function maybeSendImmediateHeartbeat(): void {
    if (!client.isConnected) return;
    const t = now();
    if (t - lastImmediateHeartbeatAtMs < ACTIVITY_HEARTBEAT_THROTTLE_MS) return;
    lastImmediateHeartbeatAtMs = t;
    sendHeartbeat();
  }

  function notifySystemIdleMs(idleMs: number | null): void {
    if (idleMs === null || !Number.isFinite(idleMs) || idleMs < 0) return;
    const systemLastActivityAtMs = now() - idleMs;
    if (systemLastActivityAtMs > lastActivityAtMs) {
      lastActivityAtMs = systemLastActivityAtMs;
    }
  }

  return {
    recordUserActivity,
    maybeSendImmediateHeartbeat,
    setFocusedSessionID(id) {
      if (focusedSessionID === id) return;
      focusedSessionID = id;
      recordUserActivity();
      sendHeartbeat();
    },
    notifyAppVisibility(nextVisible) {
      if (appVisible === nextVisible) return;
      appVisible = nextVisible;
      if (!nextVisible) {
        lastImmediateHeartbeatAtMs = now();
        sendHeartbeat();
        return;
      }
      recordUserActivity();
      lastImmediateHeartbeatAtMs = now();
      sendHeartbeat();
    },
    notifySystemIdleMs,
    async sendPeriodicHeartbeat(signal) {
      if (!client.isConnected || signal?.aborted) return;
      let idleMs = null;
      try {
        idleMs = (await input.readSystemIdleMs?.()) ?? null;
      } catch {
        // The last known activity still belongs in the heartbeat when the idle clock fails.
      }
      if (signal?.aborted) return;
      notifySystemIdleMs(idleMs);
      sendHeartbeat();
    },
    sendHeartbeat,
  };
}
