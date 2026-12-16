// The Trustme web service worker's push and notification-click handling, run in a small harness
// with the built icon placeholders substituted. The payload bounds here are the worker's own last
// guard; the daemon sends already bounded, redacted notifications.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const ORIGIN = "https://trustme.example.test";
const ICON_192 = "/icons/192.trustme.png";
const ICON_512 = "/icons/512.trustme.png";
const source = readFileSync(new URL("./static/sw.js", import.meta.url), "utf8")
  .replaceAll("__ICON_192__", ICON_192)
  .replaceAll("__ICON_512__", ICON_512);

interface NotificationOptions {
  body?: string;
  data?: Record<string, string>;
  icon?: string;
  badge?: string;
  tag?: string;
}

interface ShownNotification {
  title: string;
  options: NotificationOptions;
}

interface ClientRecord {
  url: string;
  focus(): Promise<void>;
  navigate?(url: string): Promise<void>;
  postMessage(message: unknown, targetOrigin?: string): void;
}

interface WorkerOptions {
  clients?: ClientRecord[];
}

interface PushData {
  json?: () => unknown;
  text?: () => string;
}

interface NotificationRecord {
  close(): void;
  data?: unknown;
}

function loadWorker(options: WorkerOptions = {}) {
  type Listener = (event: unknown) => void;
  const listeners = new Map<string, Listener>();
  const shown: ShownNotification[] = [];
  const opened: string[] = [];
  const self = {
    location: { origin: ORIGIN },
    addEventListener(type: string, listener: Listener) {
      listeners.set(type, listener);
    },
    skipWaiting() {},
    registration: {
      showNotification(title: string, notificationOptions: NotificationOptions) {
        shown.push({ title, options: notificationOptions });
        return Promise.resolve();
      },
    },
    clients: {
      claim: () => Promise.resolve(),
      matchAll: () => Promise.resolve(options.clients ?? []),
      openWindow(url: string) {
        opened.push(url);
        return Promise.resolve(null);
      },
    },
  };
  new Function("self", source)(self);
  return { listeners, shown, opened };
}

function pushEvent(data?: PushData) {
  const waits: Promise<unknown>[] = [];
  const event = { data, waitUntil: (promise: Promise<unknown>) => waits.push(promise) };
  return { event, waits };
}

function clickEvent(notification: NotificationRecord) {
  const waits: Promise<unknown>[] = [];
  const event = { notification, waitUntil: (promise: Promise<unknown>) => waits.push(promise) };
  return { event, waits };
}

test("push bounds the payload, keeps only routing data and shows the Trustme icons", async () => {
  const worker = loadWorker();
  const push = worker.listeners.get("push");
  expect(push).toBeDefined();
  const { event, waits } = pushEvent({
    json: () => ({
      title: "T".repeat(500),
      body: "B".repeat(5000),
      data: { serverId: "host-1", sessionID: "ses_1", extra: "not passed through" },
    }),
  });
  push!(event);
  await Promise.all(waits);
  expect(worker.shown).toHaveLength(1);
  expect(worker.shown[0]!.title).toHaveLength(200);
  expect(worker.shown[0]!.options.body).toHaveLength(2000);
  expect(worker.shown[0]!.options).toMatchObject({
    icon: ICON_512,
    badge: ICON_192,
    tag: "session:ses_1",
    data: { serverId: "host-1", sessionID: "ses_1" },
  });
  expect(worker.shown[0]!.options.data).not.toHaveProperty("extra");
});

test("push falls back to Trustme defaults for no data or a non-JSON body", async () => {
  const worker = loadWorker();
  const push = worker.listeners.get("push")!;
  const empty = pushEvent();
  push(empty.event);
  await Promise.all(empty.waits);
  expect(worker.shown[0]).toEqual({
    title: "Trustme",
    options: { body: "New activity in Trustme.", data: {}, icon: ICON_512, badge: ICON_192 },
  });

  const plain = pushEvent({
    json: () => {
      throw new Error("not JSON");
    },
    text: () => "P".repeat(3000),
  });
  push(plain.event);
  await Promise.all(plain.waits);
  expect(worker.shown[1]!.title).toBe("Trustme");
  expect(worker.shown[1]!.options.body).toHaveLength(2000);
  expect(worker.shown[1]!.options.tag).toBeUndefined();
});

test("notification click focuses the app window and opens the session route", async () => {
  const calls: string[] = [];
  const client: ClientRecord = {
    url: ORIGIN + "/",
    async focus() {
      calls.push("focus");
    },
    async navigate(url) {
      calls.push("navigate " + url);
    },
    postMessage() {
      calls.push("postMessage");
    },
  };
  const worker = loadWorker({ clients: [client] });
  let closed = false;
  const click = clickEvent({
    close: () => {
      closed = true;
    },
    data: { serverId: "host 1", sessionID: "ses/1" },
  });
  worker.listeners.get("notificationclick")!(click.event);
  await Promise.all(click.waits);
  expect(closed).toBe(true);
  const target = ORIGIN + "/h/host%201/s/ses%2F1";
  expect(calls).toEqual(["focus", "navigate " + target]);
  expect(worker.opened).toEqual([]);
});

test("notification click falls back to a message or a new window when navigate is unavailable", async () => {
  const messages: Array<{ message: unknown; origin: string | undefined }> = [];
  const client: ClientRecord = {
    url: ORIGIN + "/",
    async focus() {},
    postMessage(message, targetOrigin) {
      messages.push({ message, origin: targetOrigin });
    },
  };
  const worker = loadWorker({ clients: [client] });
  const click = clickEvent({ close() {}, data: { serverId: "h1", sessionID: "s1" } });
  worker.listeners.get("notificationclick")!(click.event);
  await Promise.all(click.waits);
  expect(messages).toEqual([
    { message: { type: "trustme:open", url: ORIGIN + "/h/h1/s/s1" }, origin: ORIGIN },
  ]);

  const opener = loadWorker();
  const openClick = clickEvent({ close() {}, data: {} });
  opener.listeners.get("notificationclick")!(openClick.event);
  await Promise.all(openClick.waits);
  expect(opener.opened).toEqual([ORIGIN + "/"]);
});
