// Session notifications and the Dock badge over NSH `Notifications`: a session that completes, fails, asks for a
// permission or asks a question notifies unless it is the one on screen; pressing it opens the session. The Board's
// alerts (`notifications.board`) show from the Board's reader host while Notify is on; pressing one opens its item.
// The copy is core's (`readSessionAttention`, `host.sessionNotification`: a completion's body is its reply).
// The Dock shows how many sessions need the user (attention, needs input, usage limited, failed); a session's
// attention waits while it or a descendant still works.
import { cleanup, effect, Notifications, type NotificationPermission, signal, Storage, untracked } from "nsh";
import { isDesktop, isMacOS, openBoardRoute } from "../../app";
import { isBoardItemRef } from "../../app/navigation/routes";
import { boardAlertsOn } from "../push/board-alerts";
import {
  createClientActivityTracker,
  HEARTBEAT_INTERVAL_MS,
} from "./client-activity";
import { readSystemIdleMs } from "./local-daemon/local-daemon-native";
import {
  dockBadgeCount,
  isParentQuestion,
  readSessionAttention,
  type BoardNotification,
  type CompletionNotification,
  type ActivityState,
  type Core,
  type HostStore,
  type SessionAttention,
  type SessionInfo,
} from "../../core";

/** The parts of NSH `Notifications` used here; tests pass a fake. */
export interface NotificationsApi {
  permission(): Promise<NotificationPermission>;
  requestPermission(): Promise<NotificationPermission>;
  show(options: { id: string; title: string; body?: string | null; silent?: boolean | null }): Promise<boolean>;
  setBadge(count: number): Promise<void>;
  on(event: "press", listener: (press: { id: string }) => void): () => void;
}

let api: NotificationsApi = Notifications;

export function configureNotifications(next: NotificationsApi): () => void {
  const previous = api;
  api = next;
  return () => {
    api = previous;
  };
}

export function notificationsApi(): NotificationsApi {
  return api;
}

// ---- settings (desktop-settings notifications.playSound) ----------------------------------------

const SETTINGS_KEY = "@hoorse:system/notifications";
const playSound = signal(true);
let settingsLoaded = false;

export const notificationSound = (): boolean => playSound();

export async function loadNotificationSettings(): Promise<void> {
  if (settingsLoaded) return;
  settingsLoaded = true;
  try {
    const raw = await Storage.getItem(SETTINGS_KEY);
    const parsed = raw ? (JSON.parse(raw) as { playSound?: unknown }) : {};
    if (typeof parsed.playSound === "boolean") playSound.set(parsed.playSound);
  } catch {
    // keep the default
  }
}

export function setNotificationSound(value: boolean, options: { persist?: boolean } = {}): void {
  playSound.set(value);
  if (options.persist !== false) void Storage.setItem(SETTINGS_KEY, JSON.stringify({ playSound: value })).catch(() => {});
}

// ---- the Dock badge --------------------------------------------------------------------------

/**
 * Every host's settled activities, for core's `dockBadgeCount`: `HostStore.settledActivities`
 * holds a session's attention while it, a subagent or one of its running jobs (`sessionRunningJobs`) still works.
 */
export function sessionActivities(hosts: readonly HostStore[]): (ActivityState | null)[] {
  return hosts.flatMap((host) => host.settledActivities());
}

// ---- session notifications -------------------------------------------------------------------

export interface NotificationTarget {
  hostId: string;
  sessionId: string;
}

const NOTIFICATION_PREFIX = "session:";

export function notificationId(target: NotificationTarget, type: string): string {
  return `${NOTIFICATION_PREFIX}${JSON.stringify([target.hostId, target.sessionId, type])}`;
}

export function parseNotificationId(id: string): NotificationTarget | null {
  if (!id.startsWith(NOTIFICATION_PREFIX)) return null;
  try {
    const [hostId, sessionId] = JSON.parse(id.slice(NOTIFICATION_PREFIX.length)) as unknown[];
    return typeof hostId === "string" && typeof sessionId === "string" ? { hostId, sessionId } : null;
  } catch {
    return null;
  }
}

const needsReply = (attention: SessionAttention) => attention.type === "permission.asked" || attention.type === "form.created";

/** A child's completion or failure belongs to its parent: only questions from it notify. */
export function quietChild(attention: SessionAttention, session: SessionInfo | undefined, host: HostStore): boolean {
  if (needsReply(attention)) return false;
  const parent = session?.parentID;
  return !!parent && parent !== session?.id && !!host.session(parent);
}

/** A child's ancestry is walked this far at most (the daemon's `MAX_ANCESTRY`). */
const MAX_ANCESTRY = 16;

/**
 * The session a subagent's permission or human-only question is attributed to: the top of its
 * ancestry in the host's catalog (the root's Work card lists it). A parent the catalog doesn't
 * hold ends the walk where it is.
 */
export function attributedSession(session: SessionInfo, host: HostStore): SessionInfo {
  const visited = new Set([session.id]);
  let top = session;
  while (top.parentID && !visited.has(top.parentID) && visited.size < MAX_ANCESTRY) {
    const parent = host.session(top.parentID);
    if (!parent) break;
    visited.add(parent.id);
    top = parent;
  }
  return top;
}

/** Survives a host reconnect, never persisted. */
const seen = new Set<string>();
function remember(id: string): boolean {
  if (seen.has(id)) return false;
  seen.add(id);
  if (seen.size > 2_048) seen.delete(seen.values().next().value!);
  return true;
}

/** The session on screen on `hostId` (`focused` read now), or null. */
function focusedOn(focused: NotificationTarget | null | (() => NotificationTarget | null), hostId: string): string | null {
  const target = typeof focused === "function" ? focused() : focused;
  return target && target.hostId === hostId ? target.sessionId : null;
}

/**
 * Whether a failure stays quiet because an automation will resume the session on schedule:
 * a fresh read of the session's pool resumes, suppressed only by a row with a real deadline.
 * Any read failure keeps the failure notification (notifications.md, "On failure, both senders
 * read the target session's schedule").
 */
async function scheduledPoolResume(host: HostStore, sessionID: string): Promise<boolean> {
  const read = host.poolResume(sessionID);
  const release = read.retain();
  try {
    await Promise.race([
      read.refresh().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 3_000)),
    ]);
    return untracked(() => read.rows()).some((row) => row.nextDueAt !== null);
  } catch {
    return false;
  } finally {
    release();
  }
}

/**
 * The desktop completion for one daemon `notifications.completion` announcement, or null: another
 * host's, the session on screen, or a repeat. The daemon settled the subtree and checked the
 * viewed watermark before sending (notifications.md); the native succeeded event never notifies
 * here.
 */
export function completionNotificationFor(
  host: HostStore,
  message: CompletionNotification,
  focused: NotificationTarget | null | (() => NotificationTarget | null),
): { id: string; title: string; body: string } | null {
  const { turnId, notification } = message;
  if (notification.data.serverId !== (host.serverId() ?? host.id)) return null;
  if (focusedOn(focused, host.id) === notification.data.sessionID) return null;
  const dedupe = JSON.stringify(["completion", host.id, notification.data.sessionID, turnId]);
  if (!remember(dedupe)) return null;
  return {
    id: notificationId({ hostId: host.id, sessionId: notification.data.sessionID }, "session.execution.succeeded"),
    title: notification.title,
    body: notification.body,
  };
}

// ---- the Board's alerts ------------------------------------------------------------------------

const BOARD_PREFIX = "board:";

export function boardNotificationId(hostId: string, item: string, alertId: string): string {
  return `${BOARD_PREFIX}${JSON.stringify([hostId, item, alertId])}`;
}

/** The item a pressed Board alert opens, or null for another notification. */
export function parseBoardNotificationId(id: string): { hostId: string; item: string } | null {
  if (!id.startsWith(BOARD_PREFIX)) return null;
  try {
    const [hostId, item] = JSON.parse(id.slice(BOARD_PREFIX.length)) as unknown[];
    return typeof hostId === "string" && isBoardItemRef(item) ? { hostId, item } : null;
  } catch {
    return null;
  }
}

/**
 * The desktop notification for one daemon `notifications.board` alert, or null: the device doesn't take this host's
 * alerts (`alerts`: not its Board reader, or Notify off; a heartbeat the daemon still holds), another host's, a ref
 * that isn't canonical, or a repeat of the alert's `id`.
 */
export function boardNotificationFor(
  host: HostStore,
  message: BoardNotification,
  alerts: boolean,
): { id: string; title: string; body: string } | null {
  const { id, notification } = message;
  if (!alerts) return null;
  if (notification.data.serverId !== (host.serverId() ?? host.id)) return null;
  if (!isBoardItemRef(notification.data.board)) return null;
  if (!remember(JSON.stringify(["board", host.id, id]))) return null;
  return { id: boardNotificationId(host.id, notification.data.board, id), title: notification.title, body: notification.body };
}

/**
 * What one event shows, or null: not an attention event, the session on screen (`focused`, read again
 * once the copy is built), a quiet child, already shown, or no copy
 * (`host.sessionNotification`: an unknown session).
 */
export async function notificationFor(
  host: HostStore,
  event: { id?: string; type: string; data: unknown },
  focused: NotificationTarget | null | (() => NotificationTarget | null),
): Promise<{ id: string; title: string; body: string } | null> {
  const attention = readSessionAttention(event as never);
  if (!attention) return null;
  // The daemon owns successful completions (settled, viewed-checked) and sends them as
  // notifications.completion; the native succeeded event never notifies here.
  if (attention.type === "session.execution.succeeded") return null;
  const onScreen = (...sessionIDs: string[]) => {
    const on = focusedOn(focused, host.id);
    return on !== null && sessionIDs.includes(on);
  };
  if (onScreen(attention.sessionID)) return null;
  const session = host.session(attention.sessionID);
  if (quietChild(attention, session, host)) return null;
  // A question the plugin routes to the parent agent does not notify from the child, and a
  // failure an automation will resume on schedule does not notify either.
  if (attention.type === "form.created" && isParentQuestion((event.data as { form?: unknown } | null | undefined)?.form) && session?.parentID) return null;
  if (attention.type === "session.execution.failed" && (await scheduledPoolResume(host, attention.sessionID))) return null;
  const dedupe = JSON.stringify([host.id, attention.sessionID, attention.type, attention.eventID ?? event.id ?? ""]);
  if ((attention.eventID || event.id) && !remember(dedupe)) return null;
  // A subagent's permission or human-only question notifies once, under its root session's name
  // (the root's Work card lists it); the daemon's push reads the same rule (notifications.md).
  const subject = session?.parentID && needsReply(attention) ? attributedSession(session, host) : session;
  const target = subject && subject.id !== attention.sessionID ? { ...attention, sessionID: subject.id } : attention;
  const built = await host.sessionNotification(target).catch(() => null);
  if (!built || onScreen(attention.sessionID, target.sessionID)) return null;
  return { id: notificationId({ hostId: host.id, sessionId: target.sessionID }, attention.type), title: built.title, body: built.body };
}

/**
 * Whether this device shows the app's own session notifications and badge. Only the desktop app does: on iOS and
 * Android local session notifications are a no-op and OS notifications return early ("mobile/native
 * notifications should be remote push only"), and MacDockBadgeSync renders nothing off the Mac. Android's come
 * from the host as push (src/features/push); iOS shows none.
 */
export function localSessionNotifications(platform: { desktop: boolean } = { desktop: isDesktop }): boolean {
  return platform.desktop;
}

/**
 * How many `useSessionNotifications` are running. A plain count: the service counts itself in its body, before any
 * effect runs, so a reader that asks in an effect finds it, and nothing has to be written inside a run.
 */
let badgeOwners = 0;

/** Whether `useSessionNotifications` is running and owns the Dock badge (not tracked: read where it is decided). */
export function sessionNotificationsBadgeOwner(): boolean {
  return badgeOwners > 0;
}

/**
 * Runs inside a component (the system service): notifies for each host's attention events, keeps the
 * Dock badge, and opens a pressed notification's session with `open`. `focused` is the session on
 * screen while the app is actively visible (session-context.tsx `focusedSessionID`). Does nothing where
 * `localSessionNotifications()` is false (`enabled`, for tests).
 */
export function useSessionNotifications(input: {
  core: Core;
  focused: () => NotificationTarget | null;
  open: (target: NotificationTarget) => void;
  enabled?: boolean;
}): void {
  if (!(input.enabled ?? localSessionNotifications())) return;
  void loadNotificationSettings();
  badgeOwners += 1;
  cleanup(() => {
    badgeOwners -= 1;
  });
  const show = (shown: { id: string; title: string; body: string } | null) =>
    shown ? api.show({ ...shown, silent: !playSound() }).catch((error) => console.warn("Session notification failed", error)) : undefined;
  effect(() => {
    const stops = input.core.hosts().map((host) => {
      const stopEvents = host.events.subscribe((frame) => {
        if (frame.type !== "event") return;
        void notificationFor(host, frame.event, input.focused)
          .then(show)
          .catch((error) => console.warn("Session notification failed", error));
      });
      // Completions arrive built by the daemon (settled, viewed-checked, recipient-checked);
      // the native succeeded event is ignored above.
      const stopCompletions =
        host.link.transport.subscribeCompletionNotifications?.((message) => void show(completionNotificationFor(host, message, input.focused))) ??
        (() => {});
      // The Board's alerts, from this device's Board reader only (board-alerts.ts).
      const stopBoard =
        host.link.transport.subscribeBoardNotifications?.(
          (message) => void show(boardNotificationFor(host, message, untracked(() => boardAlertsOn(input.core, host.id)))),
        ) ?? (() => {});
      return () => {
        stopEvents();
        stopCompletions();
        stopBoard();
      };
    });
    return () => stops.forEach((stop) => stop());
  });
  effect(() => {
    const count = dockBadgeCount(sessionActivities(input.core.hosts())) ?? 0;
    void api.setBadge(count).catch(() => {});
  });
  effect(() => {
    let stop: (() => void) | undefined;
    try {
      stop = api.on("press", (press) => {
        const target = parseNotificationId(press.id);
        if (target) input.open(target);
        const board = parseBoardNotificationId(press.id);
        // The window comes back on the item's page.
        if (board) openBoardRoute({ kind: "board", item: board.item });
      });
    } catch {
      stop = undefined;
    }
    return () => stop?.();
  });
}

// ---- client presence ----------------------------------------------------------------------------

/**
 * One presence tracker per host: the focused session
 * (the route while the app is actively visible, `focused`), whether the app is on screen
 * (`visible`), real user activity and, on the Mac, the system idle time drive the heartbeat the
 * daemon routes completions by (docs/notifications.md, Presence). The completion-notifications
 * flag rides along only on the desktop, whose OS sender delivers them; a client without one
 * advertises false by omission and does not suppress phone push. The desktop's Board-notifications
 * flag names the host that alerts it about the Board (its Board reader, with Notify on).
 */
export function useClientPresence(input: {
  core: Core;
  focused: () => NotificationTarget | null;
  visible: () => boolean;
}): void {
  const hosts = new Map<string, ReturnType<typeof startPresence>>();
  effect(() => {
    input.core.hosts();
    untracked(() => {
      const current = input.core.hosts();
      const ids = new Set(current.map((host) => host.id));
      for (const [id, entry] of hosts) {
        if (!ids.has(id)) {
          entry.stop();
          hosts.delete(id);
        }
      }
      for (const host of current) {
        if (!hosts.has(host.id)) hosts.set(host.id, startPresence(host, input));
      }
    });
  });
  effect(() => {
    const visibleNow = input.visible();
    const focused = input.focused();
    untracked(() => {
      for (const [id, entry] of hosts) {
        entry.tracker.notifyAppVisibility(visibleNow);
        entry.tracker.setFocusedSessionID(focusedOn(focused, id));
      }
    });
  });
  cleanup(() => {
    for (const entry of hosts.values()) entry.stop();
    hosts.clear();
  });
}

function startPresence(
  host: HostStore,
  input: { core: Core; focused: () => NotificationTarget | null; visible: () => boolean },
) {
  const transport = host.link.transport;
  const tracker = createClientActivityTracker({
    client: {
      get isConnected() {
        return host.connected();
      },
      sendHeartbeat: (payload) => transport.sendHeartbeat?.(payload),
    },
    deviceType: isDesktop ? "web" : "mobile",
    initialFocusedSessionID: untracked(() => focusedOn(input.focused, host.id)),
    initialAppVisible: untracked(input.visible),
    now: () => Date.now(),
    ...(isDesktop
      ? { completionNotifications: () => true, boardNotifications: () => untracked(() => boardAlertsOn(input.core, host.id)) }
      : {}),
    readSystemIdleMs: isMacOS ? async () => readSystemIdleMs() : undefined,
  });
  let controller: AbortController | null = null;
  const stopTick =
    transport.subscribeHeartbeatTick?.(() => {
      if (controller) void tracker.sendPeriodicHeartbeat(controller.signal);
    }, HEARTBEAT_INTERVAL_MS) ?? (() => {});
  const stopStatus =
    transport.subscribeConnectionStatus?.((connected) => {
      if (connected) {
        controller?.abort();
        controller = new AbortController();
        void tracker.sendPeriodicHeartbeat(controller.signal);
      } else {
        controller?.abort();
        controller = null;
      }
    }) ?? (() => {});
  return {
    tracker,
    stop: () => {
      controller?.abort();
      controller = null;
      stopTick();
      stopStatus();
    },
  };
}
