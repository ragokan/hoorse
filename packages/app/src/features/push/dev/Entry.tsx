// Dev entry for the Board's alerts in the app (PLAN-v2 §1.10): the whole app over the fixture Core and the fake Board
// source, with a simulated push tap or desktop alert.
//   nsh test src/features/push/dev/alerts.test.tsx
// Storage "@hoorse:dev/push-tap": the data of one push tap, delivered as the app launches (a cold start from a
// notification) through the push feature's own open router deps.
// Storage "@hoorse:dev/board-alert": one daemon `notifications.board` message, emitted once the local host is ready;
// "@hoorse:dev/board-alert-press": "1" presses each alert shown.
// The app writes "@hoorse:dev/shown" (the notifications shown), "@hoorse:dev/push-history" (the router's history) and
// "@hoorse:dev/leaves" (the times Back at the root left the app).
import { effect, mount, Storage } from "nsh";
import { history } from "../../../app/navigation/router";
import { configureLeaveApp } from "../../../app/platform/leave-app";
import { HoorseApp } from "../../../app";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import { registerFeatures } from "../..";
import { installBoardFixture } from "../../board/dev/fixture";
import { configureNotifications } from "../../system";
import { pushOpenDeps } from "..";
import { createNotificationOpenRouter, type NotificationTap } from "../open";

export const TAP_KEY = "@hoorse:dev/push-tap";
export const ALERT_KEY = "@hoorse:dev/board-alert";
export const PRESS_KEY = "@hoorse:dev/board-alert-press";

const core = createFixtureCore();
withExtFixtures(core);

const shown: { id: string; title: string; body?: string | null }[] = [];
const pressListeners = new Set<(press: { id: string }) => void>();
let pressShown = false;
configureNotifications({
  permission: async () => "granted",
  requestPermission: async () => "granted",
  async show(options) {
    shown.push({ id: options.id, title: options.title, body: options.body });
    await Storage.setItem("@hoorse:dev/shown", JSON.stringify(shown));
    if (pressShown) for (const listener of [...pressListeners]) listener({ id: options.id });
    return true;
  },
  setBadge: async () => {},
  on(_event, listener) {
    pressListeners.add(listener);
    return () => pressListeners.delete(listener);
  },
});
let leaves = 0;
configureLeaveApp({
  async moveTaskToBack() {
    await Storage.setItem("@hoorse:dev/leaves", String(++leaves));
    return true;
  },
  startedFromHome: async () => false,
});
registerFeatures(core);

async function start() {
  const [tap, alert, press] = await Promise.all([TAP_KEY, ALERT_KEY, PRESS_KEY].map((key) => Storage.getItem(key).catch(() => null)));
  pressShown = press === "1";
  const transport = fixtureTransport(core);
  installBoardFixture(transport, {});
  // A cold start from a notification: the tap arrives before the saved hosts load.
  if (tap) {
    const source = { subscribe: (onTap: (tap: NotificationTap) => void) => (onTap({ id: "tap-1", data: JSON.parse(tap) }), () => {}) };
    createNotificationOpenRouter({ source, ...pushOpenDeps(core) }).start();
  }
  mount(() => {
    effect(() => void Storage.setItem("@hoorse:dev/push-history", JSON.stringify(history())));
    return <HoorseApp core={core} />;
  });
  const host = core.host("local")!;
  while (host.phase() !== "ready") await new Promise((resolve) => setTimeout(resolve, 20));
  if (alert) {
    // The system service subscribes once the host is listed; the daemon sends after the next board.mine read.
    await new Promise((resolve) => setTimeout(resolve, 200));
    transport.emitBoardNotification(JSON.parse(alert));
    transport.emitBoardNotification(JSON.parse(alert));
  }
}
void start();
