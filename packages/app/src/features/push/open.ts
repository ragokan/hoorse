// A press of a push notification opens its session (or its host). The taps are nsh-extra's
// `Push.on("press")` events, whose payload is the intent's extras that HoorsePush.java put there:
// `id` (the payload's tag or the FCM message id) and `body` (the push's data, JSON).
// nsh-extra keeps the press that launched the app until the first listener, so `subscribe` alone covers the
// launch (the source's `takeLaunchTap`, expo's kept last response, has nothing left to read here).

export interface NotificationTap {
  id: string;
  data: Record<string, unknown> | undefined;
}

export interface NotificationOpenSource {
  subscribe(onTap: (tap: NotificationTap) => void): () => void;
}

export type NotificationOpenTarget =
  | { kind: "session"; serverId: string; sessionID: string }
  | { kind: "host"; serverId: string };

function readId(data: object, key: string): string {
  const value: unknown = Reflect.get(data, key);
  return typeof value === "string" ? value.trim() : "";
}

export function parseNotificationOpenTarget(data: unknown): NotificationOpenTarget | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const serverId = readId(data, "serverId");
  if (!serverId) return null;
  const sessionID = readId(data, "sessionID");
  if (sessionID) return { kind: "session", serverId, sessionID };
  return { kind: "host", serverId };
}

/** nsh-extra's press payload (`{ id, body }` extras) as the source's tap: `body` parsed as the data. */
export function tapFromPress(payload: unknown, fallbackId: string): NotificationTap {
  const extras = typeof payload === "object" && payload !== null && !Array.isArray(payload) ? payload : {};
  // HoorsePush.java's `id`; FCM's own display of a notification message (the app in the background) puts the
  // message's data and `google.message_id` there instead.
  const id = Reflect.get(extras, "id") ?? Reflect.get(extras, "google.message_id");
  const body: unknown = Reflect.get(extras, "body");
  let data: unknown = body;
  if (typeof body === "string") {
    try {
      data = JSON.parse(body);
    } catch {
      data = undefined;
    }
  }
  return {
    id: typeof id === "string" && id ? id : fallbackId,
    data: typeof data === "object" && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : undefined,
  };
}

/** The tap source over nsh-extra's `Push` (source.native.ts over expo-notifications). */
export function createPushOpenSource(push: { on(event: "press", listener: (event: { payload: unknown }) => void): () => void }): NotificationOpenSource {
  let presses = 0;
  return {
    subscribe(onTap) {
      const stop = push.on("press", ({ payload }) => onTap(tapFromPress(payload, `press:${++presses}`)));
      return typeof stop === "function" ? stop : () => {};
    },
  };
}

interface NotificationOpenRouterDeps {
  source: NotificationOpenSource;
  openSession: (target: { serverId: string; sessionID: string }) => void;
  openHost: (serverId: string) => void;
  onTarget?: (target: NotificationOpenTarget) => void;
}

export function createNotificationOpenRouter(deps: NotificationOpenRouterDeps) {
  const handledIds = new Set<string>();
  function receive(tap: NotificationTap) {
    if (handledIds.has(tap.id)) return;
    handledIds.add(tap.id);
    if (handledIds.size > 2_048) handledIds.delete(handledIds.values().next().value!);
    const target = parseNotificationOpenTarget(tap.data);
    if (!target) return;
    deps.onTarget?.(target);
    if (target.kind === "session") deps.openSession({ serverId: target.serverId, sessionID: target.sessionID });
    else deps.openHost(target.serverId);
  }
  return {
    start() {
      return deps.source.subscribe(receive);
    },
  };
}
