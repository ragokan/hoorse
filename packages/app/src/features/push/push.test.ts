// Headless: the token flow over a fake nsh-extra Push, a fake permission, Storage and a stubbed Expo endpoint,
// and the notification-open model.
import { signal } from "nsh";
import { describe, expect, test } from "nsh/test";
import { configureHosts } from "../../app/hosts";
import { resetNavigation, route } from "../../app/navigation/router";
import { clearPendingDeepLinks, flushPendingDeepLinks, openSessionTarget, pendingDeepLinkCount } from "../../app/root";
import { boardAlertsFor } from "./board-alerts";
import { expoPushTokenRequestBody, EXPO_PUSH_TOKEN_URL } from "./expo-token";
import { createNotificationOpenRouter, createPushOpenSource, parseNotificationOpenTarget, tapFromPress } from "./open";
import {
  hostSubscription,
  INSTALLATION_ID_KEY,
  PushTokens,
  revokeSubscription,
  startSubscription,
  storageKey,
  type PermissionState,
  type PushApi,
  type PushClient,
  type PushDeps,
} from "./subscriptions";

/** Runs every queued microtask. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function fakePush(token = "fcm-1") {
  const listeners = { token: new Set<(e: { token: string }) => void>(), press: new Set<(e: { payload: unknown }) => void>() };
  let registers = 0;
  const push = {
    available: async () => true,
    register: async () => {
      registers++;
      return { token };
    },
    on: (event: "token" | "press", listener: (e: never) => void) => {
      (listeners[event] as Set<unknown>).add(listener);
      return () => (listeners[event] as Set<unknown>).delete(listener);
    },
  } as PushApi;
  return {
    push,
    registers: () => registers,
    refresh: (next: string) => listeners.token.forEach((l) => l({ token: next })),
    press: (payload: unknown) => listeners.press.forEach((l) => l({ payload })),
  };
}

function setup(options: { permission?: PermissionState; request?: PermissionState; storage?: Record<string, string> } = {}) {
  const push = fakePush();
  const store = new Map(Object.entries(options.storage ?? {}));
  const posts: { url: string; body: Record<string, unknown> }[] = [];
  const permission = { asked: 0 };
  const deps: PushDeps = {
    push: push.push,
    notifications: {
      permission: async () => options.permission ?? "granted",
      requestPermission: async () => {
        permission.asked++;
        return options.request ?? "granted";
      },
    },
    storage: {
      getItem: async (k) => store.get(k) ?? null,
      setItem: async (k, v) => void store.set(k, v),
      removeItem: async (k) => void store.delete(k),
    },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      posts.push({ url, body });
      return { ok: true, status: 200, text: async () => JSON.stringify({ data: { expoPushToken: `ExponentPushToken[${String(body.deviceToken)}]` } }) };
    },
    randomUUID: () => "ABCDEF00-1111-2222-3333-444455556666",
  };
  return { push, store, posts, permission, deps, tokens: new PushTokens(deps) };
}

function fakeClient(connected = true) {
  const registered: string[] = [];
  const alerts: (boolean | undefined)[] = [];
  const revoked: string[] = [];
  const listeners = new Set<(s: { status: string }) => void>();
  const client: PushClient & { connected: boolean } = {
    connected,
    get isConnected() {
      return this.connected;
    },
    registerPushToken: (t, options) => {
      registered.push(t);
      alerts.push(options?.boardAlerts);
    },
    unregisterPushToken: async (t) => void revoked.push(t),
    subscribeConnectionStatus: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return { client, registered, alerts, revoked, emit: (status: string) => listeners.forEach((l) => l({ status })) };
}

describe("Expo push token", () => {
  test("posts what expo-notifications posts on Android", () => {
    expect(EXPO_PUSH_TOKEN_URL).toBe("https://exp.host/--/api/v2/push/getExpoPushToken");
    expect(expoPushTokenRequestBody({ deviceToken: "fcm", deviceId: "ABC-1" })).toEqual({
      type: "fcm",
      deviceId: "abc-1",
      development: false,
      appId: "com.ragokan.hoorse",
      deviceToken: "fcm",
      projectId: "1aa8dfc6-adf6-480f-8273-ab11563887b7",
    });
  });

  test("names the running build's own Android package, so Hoorse Beta's token is Hoorse Beta's", () => {
    expect(expoPushTokenRequestBody({ deviceToken: "fcm", deviceId: "a", appId: "com.ragokan.hoorse.beta" }).appId).toBe(
      "com.ragokan.hoorse.beta",
    );
  });
});

describe("subscriptions", () => {
  test("registers the Expo token on connect, caches it per server, and again on every connect", async () => {
    const s = setup();
    const c = fakeClient();
    const stop = startSubscription(s.deps, s.tokens, { client: c.client, serverId: "srv" });
    await flush();
    expect(c.registered).toEqual(["ExponentPushToken[fcm-1]"]);
    expect(s.store.get(storageKey("srv"))).toBe("ExponentPushToken[fcm-1]");
    expect(s.posts).toHaveLength(1);
    expect(s.posts[0]!.body.deviceId).toBe("abcdef00-1111-2222-3333-444455556666");
    expect(s.store.get(INSTALLATION_ID_KEY)).toBe("ABCDEF00-1111-2222-3333-444455556666");
    c.emit("connected");
    expect(c.registered).toHaveLength(2);
    stop();
    c.emit("connected");
    expect(c.registered).toHaveLength(2);
  });

  test("a token the disk refuses to save still registers", async () => {
    const s = setup();
    s.deps.storage.setItem = async () => {
      throw new Error("disk full (probe)");
    };
    const c = fakeClient();
    startSubscription(s.deps, s.tokens, { client: c.client, serverId: "srv" });
    await flush();
    expect(c.registered).toEqual(["ExponentPushToken[fcm-1]"]);
  });

  test("one FCM registration and one Expo request serve every server", async () => {
    const s = setup();
    const a = fakeClient();
    const b = fakeClient();
    startSubscription(s.deps, s.tokens, { client: a.client, serverId: "a" });
    startSubscription(s.deps, s.tokens, { client: b.client, serverId: "b" });
    await flush();
    expect(s.push.registers()).toBe(1);
    expect(s.posts).toHaveLength(1);
    expect([a.registered, b.registered]).toEqual([["ExponentPushToken[fcm-1]"], ["ExponentPushToken[fcm-1]"]]);
  });

  test("asks for the permission once undecided, and forgets the token when it is refused", async () => {
    const asked = setup({ permission: "default", request: "granted" });
    startSubscription(asked.deps, asked.tokens, { client: fakeClient().client, serverId: "srv" });
    await flush();
    expect(asked.permission.asked).toBe(1);

    const denied = setup({ permission: "denied", storage: { [storageKey("srv")]: "ExponentPushToken[old]" } });
    const c = fakeClient();
    startSubscription(denied.deps, denied.tokens, { client: c.client, serverId: "srv" });
    await flush();
    expect(denied.permission.asked).toBe(0);
    expect(c.registered).toEqual([]);
    expect(denied.store.has(storageKey("srv"))).toBe(false);
    expect(denied.push.registers()).toBe(0);
  });

  test("a token FCM changes goes to Expo again, and a new Expo token to the host", async () => {
    const s = setup();
    const c = fakeClient();
    startSubscription(s.deps, s.tokens, { client: c.client, serverId: "srv" });
    await flush();
    s.push.refresh("fcm-2");
    await flush();
    expect(s.posts.map((p) => p.body.deviceToken)).toEqual(["fcm-1", "fcm-2"]);
    expect(c.registered).toEqual(["ExponentPushToken[fcm-1]", "ExponentPushToken[fcm-2]"]);
    s.push.refresh("fcm-2");
    await flush();
    expect(s.posts).toHaveLength(2);
  });

  test("waits for a connection before registering", async () => {
    const s = setup();
    const c = fakeClient(false);
    startSubscription(s.deps, s.tokens, { client: c.client, serverId: "srv" });
    await flush();
    expect(c.registered).toEqual([]);
    c.client.connected = true;
    c.emit("connected");
    expect(c.registered).toEqual(["ExponentPushToken[fcm-1]"]);
  });

  test("Board alerts: only the reader host while Notify is on", () => {
    expect(boardAlertsFor({ notify: true, readerHostId: "a", hostId: "a" })).toBe(true);
    expect(boardAlertsFor({ notify: true, readerHostId: "a", hostId: "b" })).toBe(false);
    expect(boardAlertsFor({ notify: false, readerHostId: "a", hostId: "a" })).toBe(false);
    expect(boardAlertsFor({ notify: true, readerHostId: null, hostId: "a" })).toBe(false);
  });

  test("registers boardAlerts for the reader host only, and again when the reader or Notify changes", async () => {
    const s = setup();
    const notify = signal(true);
    const reader = signal<string | null>("a");
    const hosts = { a: fakeClient(), b: fakeClient() };
    for (const id of ["a", "b"] as const)
      hostSubscription(s.deps, s.tokens, {
        client: hosts[id].client,
        serverId: `srv_${id}`,
        boardAlerts: () => boardAlertsFor({ notify: notify(), readerHostId: reader(), hostId: id }),
      });
    await flush();
    expect([hosts.a.alerts, hosts.b.alerts]).toEqual([[true], [false]]);
    // The reader moves to b: both hosts hear it, with no new Expo request.
    reader.set("b");
    await flush();
    expect([hosts.a.alerts, hosts.b.alerts]).toEqual([[true, false], [false, true]]);
    // Notify off: only the reader, whose flag changed, registers again.
    notify.set(false);
    await flush();
    expect([hosts.a.alerts, hosts.b.alerts]).toEqual([[true, false], [false, true, false]]);
    // A change that leaves a host's flag as it was registers nothing.
    reader.set("a");
    await flush();
    expect([hosts.a.alerts, hosts.b.alerts]).toEqual([[true, false], [false, true, false]]);
    expect(s.posts).toHaveLength(1);
    expect(hosts.a.registered.every((token) => token === "ExponentPushToken[fcm-1]")).toBe(true);
  });

  test("revokes the cached token over a live connection and forgets it", async () => {
    const s = setup({ storage: { [storageKey("srv")]: "ExponentPushToken[x]" } });
    const c = fakeClient();
    await revokeSubscription(s.deps, { client: c.client, serverId: "srv" });
    expect(c.revoked).toEqual(["ExponentPushToken[x]"]);
    expect(s.store.has(storageKey("srv"))).toBe(false);
    const offline = setup({ storage: { [storageKey("srv")]: "ExponentPushToken[x]" } });
    await revokeSubscription(offline.deps, { client: null, serverId: "srv" });
    expect(offline.store.has(storageKey("srv"))).toBe(false);
  });
});

describe("notification open", () => {
  const cases: [unknown, unknown][] = [
    [undefined, null],
    [null, null],
    [[], null],
    [{ sessionID: "a" }, null],
    [{ serverId: " " }, null],
    [{ serverId: " h " }, { kind: "host", serverId: "h" }],
    [{ serverId: "h", sessionID: "a" }, { kind: "session", serverId: "h", sessionID: "a" }],
    [{ serverId: "h", folderId: "stale", sessionID: "a" }, { kind: "session", serverId: "h", sessionID: "a" }],
    // A Board alert names its item's canonical ref.
    [{ serverId: "h", board: "northwind/aurora#702" }, { kind: "board", serverId: "h", item: "northwind/aurora#702" }],
    [{ serverId: "h", board: " northwind/aurora#702 " }, { kind: "board", serverId: "h", item: "northwind/aurora#702" }],
    // A ref that isn't canonical is ignored: the host opens, as an app without Board alerts opens it.
    [{ serverId: "h", board: "northwind/aurora" }, { kind: "host", serverId: "h" }],
    [{ serverId: "h", board: "northwind/aurora#702?x" }, { kind: "host", serverId: "h" }],
    [{ serverId: "h", board: 702 }, { kind: "host", serverId: "h" }],
    [{ board: "northwind/aurora#702" }, null],
    [{ serverId: "h", sessionID: "a", board: "northwind/aurora#702" }, { kind: "session", serverId: "h", sessionID: "a" }],
  ];
  for (const [data, expected] of cases) {
    test(`parses ${JSON.stringify(data)}`, () => expect(parseNotificationOpenTarget(data)).toEqual(expected));
  }

  test("reads HoorsePush.java's extras as the tap", () => {
    expect(tapFromPress({ id: "m1", body: '{"serverId":"h","sessionID":"s"}' }, "x")).toEqual({
      id: "m1",
      data: { serverId: "h", sessionID: "s" },
    });
    expect(tapFromPress({ body: "not json" }, "press:1")).toEqual({ id: "press:1", data: undefined });
    // FCM's own display in the background (Expo sends notification messages): the data and google.message_id.
    expect(tapFromPress({ body: '{"serverId":"h","sessionID":"s"}', "google.message_id": "0:17%ab", title: "T", message: "M" }, "x")).toEqual({
      id: "0:17%ab",
      data: { serverId: "h", sessionID: "s" },
    });
  });

  test("opens a pressed session at once, and each tap once", () => {
    const push = fakePush();
    const opened: unknown[] = [];
    const targets: unknown[] = [];
    const stop = createNotificationOpenRouter({
      source: createPushOpenSource(push.push),
      onTarget: (t) => targets.push(t),
      openSession: (t) => opened.push(t),
      openHost: (serverId) => opened.push({ host: serverId }),
      openBoard: (t) => opened.push({ board: t }),
    }).start();
    const session = { id: "m1", body: JSON.stringify({ serverId: "h", sessionID: "s" }) };
    push.press(session);
    push.press(session);
    push.press({ id: "m2", body: JSON.stringify({ serverId: "h" }) });
    expect(targets).toEqual([
      { kind: "session", serverId: "h", sessionID: "s" },
      { kind: "host", serverId: "h" },
    ]);
    expect(opened).toEqual([{ serverId: "h", sessionID: "s" }, { host: "h" }]);
    stop();
  });

  test("a pressed Board alert opens its item, once", () => {
    const push = fakePush();
    const opened: unknown[] = [];
    const stop = createNotificationOpenRouter({
      source: createPushOpenSource(push.push),
      openSession: (t) => opened.push(t),
      openHost: (serverId) => opened.push({ host: serverId }),
      openBoard: (t) => opened.push({ board: t }),
    }).start();
    const alert = { id: "b1", body: JSON.stringify({ serverId: "h", board: "northwind/aurora#702" }) };
    push.press(alert);
    push.press(alert);
    push.press({ id: "b2", body: JSON.stringify({ serverId: "h", board: "northwind/aurora" }) });
    expect(opened).toEqual([{ board: { serverId: "h", item: "northwind/aurora#702" } }, { host: "h" }]);
    stop();
  });

  test("a press for a saved host opens its session before the host connects, once the saved hosts load", () => {
    // Cold start: nothing is connected yet, so only the saved entry names the daemon.
    let loaded = false;
    configureHosts({
      hostIds: () => (loaded ? ["host-a"] : []),
      registryLoaded: () => loaded,
      ready: () => Promise.resolve(),
      anyHostOnline: () => false,
      firstOnlineHostId: () => null,
      hostIdForServerId: () => null,
      hostIdForSavedServerId: (serverId) => (loaded && serverId === "srv_a" ? "host-a" : null),
      sessionFolder: () => null,
    });
    resetNavigation();
    clearPendingDeepLinks();
    const push = fakePush();
    const stop = createNotificationOpenRouter({
      source: createPushOpenSource(push.push),
      openSession: openSessionTarget,
      openHost: () => {},
      openBoard: () => {},
    }).start();
    push.press({ id: "m1", body: JSON.stringify({ serverId: "srv_a", sessionID: "ses_1" }) });
    expect(route()).toEqual({ kind: "startup" });
    expect(pendingDeepLinkCount()).toBe(1);
    loaded = true;
    flushPendingDeepLinks();
    expect(route()).toEqual({ kind: "session", hostId: "host-a", sessionId: "ses_1" });
    expect(pendingDeepLinkCount()).toBe(0);
    stop();
  });
});
