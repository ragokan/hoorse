// The panel's "+" menu: New Side chat says why it is off (side-panel/new-tab-menu.tsx: `newTab.sideChat.reason`, set
// in session/frame.tsx `sideChatReason`). Here the action's `reason` (src/app actions registry) comes from a
// stand-in for the session feature's `session.side-chat` registration (files/dev/Entry.tsx, `files.side-chat`).
//   nsh test src/features/panel/dev/new-tab-menu.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "../../files/dev/Entry.tsx";
const WORKSPACE_ENTRY = "../../../app/testing/workspace-app.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const MAC = { platform: "macos" as const, width: 1200, height: 800 };
const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const RUNS_KEY = "@hoorse:files-dev/side-chat-runs";

const FIRST_RESPONSE = "Available after the first response";
const READ_ONLY = "This session is read only";
const FORKING = "Forking Side chat…";
const NO_MAIN_CHAT = "No main chat to fork";

async function openPanel(size: typeof MAC | typeof PHONE): Promise<App> {
  const app = await open(ENTRY, { ...size, storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  await app.waitFor("id:placeholder-session");
  await app.waitFor("id:launch-cover", { state: "gone" });
  // The session here is a placeholder with no header toggle: the shortcut is the same action.
  await app.keyboard.press("mod+l");
  await app.waitFor("id:file-explorer-row-0");
  return app;
}

async function openMenu(app: App): Promise<void> {
  await app.press("id:side-panel-new-tab");
  await app.waitFor("id:side-panel-new-side-chat");
}

test("with no session feature registered the item says there is no main chat to fork", async () => {
  using app = await openPanel(MAC);
  await openMenu(app);
  expect(app.shows(`text:${NO_MAIN_CHAT}`)).toBe(true);
  expect(app.enabled("id:side-panel-new-side-chat")).toBe(false);
});

test("an action that is off shows its reason in place of that text, and does not run", async () => {
  using app = await openPanel(MAC);
  await app.host.send("files.side-chat", { reason: FIRST_RESPONSE });
  await openMenu(app);
  await app.waitFor(`text:${FIRST_RESPONSE}`);
  expect(app.shows(`text:${NO_MAIN_CHAT}`)).toBe(false);
  expect(app.enabled("id:side-panel-new-side-chat")).toBe(false);
  expect(app.storage()[RUNS_KEY]).toBeUndefined();
});

test("the reason follows the action while the menu is open; with none, the item is on and runs from the menu", async () => {
  using app = await openPanel(MAC);
  await app.host.send("files.side-chat", { reason: READ_ONLY });
  await openMenu(app);
  await app.waitFor(`text:${READ_ONLY}`);
  // Another reason replaces it (a fork under way: "<action>…").
  await app.host.send("files.side-chat", { reason: FORKING });
  await app.waitFor(`text:${FORKING}`);
  expect(app.shows(`text:${READ_ONLY}`)).toBe(false);
  expect(app.enabled("id:side-panel-new-side-chat")).toBe(false);
  // No reason: the item is on, with no description under it.
  await app.host.send("files.side-chat", { reason: null });
  await app.waitUntil(() => app.enabled("id:side-panel-new-side-chat"));
  expect(app.shows(`text:${FORKING}`)).toBe(false);
  expect(app.shows(`text:${NO_MAIN_CHAT}`)).toBe(false);
  await app.press("id:side-panel-new-side-chat");
  await app.waitUntil(() => app.storage()[RUNS_KEY] === JSON.stringify(["menu"]));
});

test("removing the action brings back the no main chat text", async () => {
  using app = await openPanel(MAC);
  await app.host.send("files.side-chat", { reason: FIRST_RESPONSE });
  await openMenu(app);
  await app.waitFor(`text:${FIRST_RESPONSE}`);
  await app.host.send("files.side-chat-off");
  await app.waitFor(`text:${NO_MAIN_CHAT}`);
  expect(app.shows(`text:${FIRST_RESPONSE}`)).toBe(false);
});

test("android phone: the anchored + menu shows the reason too", async () => {
  using app = await openPanel(PHONE);
  await app.host.send("files.side-chat", { reason: FIRST_RESPONSE });
  await openMenu(app);
  await app.waitFor(`text:${FIRST_RESPONSE}`);
  expect(app.shows(`text:${NO_MAIN_CHAT}`)).toBe(false);
  expect(app.enabled("id:side-panel-new-side-chat")).toBe(false);
});

test("the panel's '+' and the Files toolbar buttons (ToolbarButton): the tooltip label is sm", async () => {
  using app = await openPanel(MAC);
  await app.hover("id:side-panel-new-tab");
  await app.waitFor("text:New tab");
  expect(app.spanStyle("text:New tab").fontSize).toBe(13);
  await app.hover("id:files-refresh");
  await app.waitFor("text:Refresh files");
  expect(app.spanStyle("text:Refresh files").fontSize).toBe(13);
});

test("a header toggle's tooltip (HeaderToggleButton) stays base", async () => {
  using app = await open(WORKSPACE_ENTRY, { ...MAC, storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  await app.waitFor("id:side-panel-toggle");
  await app.hover("id:side-panel-toggle");
  await app.waitFor("text:Toggle side panel");
  expect(app.spanStyle("text:Toggle side panel").fontSize).toBe(15);
});
