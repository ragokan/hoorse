// Frames of Trustme's agent page (src/trustme/chat/dev/Entry.tsx): the Mac window at 1200 pt, and the same page at
// phone width (390 pt, the compact layout) with the chats sheet and Files open, and the past chats and one opened read only. Headless runs draw nothing (they only
// walk the screens); on the desktop host, from packages/app (the frames land in artifacts/agent-page/<platform>/):
//   nsh test --target macos src/trustme/chat/dev/chat.screens.test.tsx   → artifacts/agent-page/macos/*.png
//   nsh test --target web src/trustme/chat/dev/chat.screens.test.tsx     → artifacts/agent-page/web/*.png
// In a browser the widget frames load from `bun trustme/daemon/genui/dev-frame-server.ts`, started first (the dev server
// has no /genui/frame).
import { type App, expect, open, test } from "nsh/test";
import { alertShown, cancelAlerts, confirmAlerts } from "../../../testing/alerts";
import { PACKING_SESSION_ID, startLiveTool } from "./picture-chat";
import { EARLIER_HISTORY_ID, GROCERIES_SESSION_ID, MAIN_SESSION_ID, PAST_CHAT_ID, SPLIT_WIDGET_PART_ID } from "./fixture";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const ATTACH_KEY = "@hoorse:dev/chat-attach";
const FRAME_URL_KEY = "@hoorse:dev/genui-frame-url";
// trustme/daemon/genui/dev-frame-server.ts's address.
const FRAME_URL = "http://127.0.0.1:47390/genui/frame";

async function start(options: { width: number; height: number; sessionId?: string }): Promise<App> {
  const app = await open(ENTRY, {
    platform: "macos",
    width: options.width,
    height: options.height,
    storage: {
      [ROUTE_KEY]: JSON.stringify({ kind: "session", hostId: "local", sessionId: options.sessionId ?? MAIN_SESSION_ID }),
      [ATTACH_KEY]: "1",
      [FRAME_URL_KEY]: FRAME_URL,
    },
    colorScheme: "dark",
  });
  await app.waitFor("id:session-header", { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  return app;
}

async function shot(app: App, name: string) {
  await app.wait(450);
  const platform = app.storage()["harness.platform"] ?? "unknown";
  await app.screenshot(`artifacts/agent-page/${platform}/${name}.png`);
}

test("desktop: the main chat with its tabs, its conversation, a permission card and an attachment", async () => {
  using app = await start({ width: 1200, height: 800 });
  await app.waitFor("id:trustme-chat-tabs");
  await app.waitFor("id:trustme-chat-tab-" + GROCERIES_SESSION_ID);
  await app.waitFor("id:permission-request-card");
  await app.waitFor("id:composer-attachment-tray");
  await app.waitFor("id:genui-widget-" + SPLIT_WIDGET_PART_ID, { timeout: 30_000 });
  await app.wait(2000);
  await shot(app, "desktop-main");
});

test("desktop: an extra chat opened from its tab", async () => {
  using app = await start({ width: 1200, height: 800 });
  await app.waitFor("id:trustme-chat-tab-" + GROCERIES_SESSION_ID);
  await app.press("id:trustme-chat-tab-" + GROCERIES_SESSION_ID);
  await app.waitFor("text:Added oat milk and two lemons.");
  await shot(app, "desktop-extra-chat");
});

test("desktop: Clear chat asks first, then deletes every message of the chat on screen and keeps the chat", async () => {
  using app = await start({ width: 1200, height: 800, sessionId: GROCERIES_SESSION_ID });
  await app.waitFor("text:Added oat milk and two lemons.");
  cancelAlerts(app);
  await app.press("id:trustme-chat-clear");
  const alert = await alertShown(app);
  expect(alert.title).toBe("Clear chat?");
  expect(alert.message).toBe("Every message in this chat is deleted for everyone who uses Harbor Assistant. Memories stay. This can't be undone.");
  await app.wait(300);
  expect(app.shows("text:Added oat milk and two lemons.")).toBe(true);
  confirmAlerts(app);
  await app.press("id:trustme-chat-clear");
  await alertShown(app);
  await app.waitFor("text:Added oat milk and two lemons.", { state: "gone" });
  expect(app.shows("text:Add oat milk and two lemons to the list.")).toBe(false);
  expect(app.shows("id:trustme-chat-tab-" + GROCERIES_SESSION_ID)).toBe(true);
  // The task list's read during the revert settles empty: no "Tasks unavailable" pill.
  await app.wait(1500);
  expect(app.count("id:agent-task-list-header")).toBe(0);
  await shot(app, "desktop-cleared-chat");
});

test("desktop: Files lists the agent's folder, read only", async () => {
  using app = await start({ width: 1200, height: 800 });
  await app.waitFor("id:trustme-chat-files");
  await app.press("id:trustme-chat-files");
  await app.waitFor("id:trustme-files-dialog");
  await app.waitFor("text:shopping-list.md");
  await shot(app, "desktop-files");
});

test("desktop: Past chats lists the closed and imported chats; one opens read only", async () => {
  using app = await start({ width: 1200, height: 800 });
  await app.waitFor("id:trustme-chat-past");
  await app.press("id:trustme-chat-past");
  await app.waitFor("id:trustme-past-chat-" + EARLIER_HISTORY_ID);
  await shot(app, "desktop-past-chats");
  await app.press("id:trustme-past-chat-" + PAST_CHAT_ID);
  await app.waitFor("text:Booked two lanes for Saturday at 3.");
  await app.waitFor("id:agent-archived-callout");
  await shot(app, "desktop-past-chat");
});

// The agent page shows neither coding chip: no MCP pill, no diff stat pill (Hoorse's session shows both). The chips
// load within a moment, so the count waits for them.
test("desktop: no MCP or diff chip above the composer", async () => {
  using app = await start({ width: 1200, height: 800 });
  await app.waitFor("id:composer-attachment-tray");
  await app.wait(3000);
  expect(app.count("id:composer-mcp-pill")).toBe(0);
  expect(app.count("id:composer-diff-stat-pill")).toBe(0);
});

// The macOS window does not narrow to a phone's width, so the phone frames come from the web target (the 390 pt
// viewport is the compact layout). On the Mac this test stands down.
test("phone width: the main chat with the chats switcher open", async () => {
  using app = await start({ width: 390, height: 844 });
  if (app.storage()["harness.platform"] !== "web") return;
  await app.waitFor("id:trustme-chat-switch");
  await shot(app, "phone-main");
  await app.press("id:trustme-chat-switch");
  await app.waitFor("id:trustme-chats-dialog");
  await app.waitFor("id:trustme-chats-past");
  await shot(app, "phone-chats");
  await app.press("id:trustme-past-chat-" + EARLIER_HISTORY_ID);
  await app.waitFor("text:He comes back on Tuesday to swap the valve.");
  await app.waitFor("id:agent-archived-callout");
  await shot(app, "phone-past-chat");
});

test("phone width: Clear chat at the foot of the chats sheet clears the chat on screen", async () => {
  using app = await start({ width: 390, height: 844, sessionId: GROCERIES_SESSION_ID });
  if (app.storage()["harness.platform"] !== "web") return;
  await app.waitFor("text:Added oat milk and two lemons.");
  await app.press("id:trustme-chat-switch");
  await app.waitFor("id:trustme-chats-clear");
  await shot(app, "phone-chats-clear");
  confirmAlerts(app);
  await app.press("id:trustme-chats-clear");
  expect((await alertShown(app)).title).toBe("Clear chat?");
  await app.waitFor("id:trustme-chats-dialog", { state: "gone" });
  await app.waitFor("text:Added oat milk and two lemons.", { state: "gone" });
  await shot(app, "phone-cleared-chat");
});

// A widget card at phone width: the frame shows whether the card fits the 390 pt column.
test("phone width: a widget card in the timeline", async () => {
  using app = await start({ width: 390, height: 844 });
  if (app.storage()["harness.platform"] !== "web") return;
  await app.waitFor("id:genui-widget-" + SPLIT_WIDGET_PART_ID, { timeout: 15_000 });
  // The card takes the page's own height (a title and a line), not its first 150 pt.
  await app.waitUntil(() => (app.layout("id:genui-widget-page-" + SPLIT_WIDGET_PART_ID)?.height ?? 150) < 150, { timeout: 10_000 });
  // The approval under it is tall at this width and pins the timeline's end: scroll back so the widget shows whole.
  await app.scroll("id:agent-stream-list", -240);
  await app.wait(1000);
  expect(app.layout("id:genui-widget-" + SPLIT_WIDGET_PART_ID)!.clipped).toBe(false);
  await shot(app, "phone-widget");
});

test("phone width: a widget written live shows its content", async () => {
  using app = await start({ width: 390, height: 844, sessionId: PACKING_SESSION_ID });
  if (app.storage()["harness.platform"] !== "web") return;
  await app.waitFor("id:trustme-pictures", { timeout: 20_000 });
  const play = await startLiveTool(app, "w_live", "show_widget");
  // Long enough for a frame opened too early to say hello and take an empty page.
  await app.wait(1500);
  const input = { title: "Bags", html: '<div style="height:400px">Two bags</div>' };
  await play("session.tool.called", { input, executed: true });
  await play("session.tool.success", { content: [{ type: "text", text: "ok" }], metadata: {}, executed: true });
  // An idle browser page can hold back a host event's update until something moves it.
  await app.scroll("id:agent-stream-list", 100);
  // The page reports its content's height; an empty one reports none.
  await app.waitUntil(() => (app.layout("id:genui-widget-page-w_live")?.height ?? 0) >= 400, { timeout: 10_000 });
  await shot(app, "phone-widget-live");
});
