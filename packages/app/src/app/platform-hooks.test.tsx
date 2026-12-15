// Headless tests of the second round of shell hooks: quitting, services, activity, the default
// shortcuts (they can't be rebound), adding side panel tabs, session action errors and PageLayout's corners.
import { expect, open, test } from "nsh/test";
import { warmUp } from "../testing/warm-up";

const ENTRY = "./testing/platform-hooks-app.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });

await warmUp(ENTRY, WINDOW);
const text = (app: { texts(): string[] }, prefix: string) => app.texts().find((t) => t.startsWith(prefix)) ?? "";

test("a quit asks nothing: it runs every cleanup, then quits", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:placeholder-new");

  await app.quitRequest();
  await app.waitUntil(() => app.quit());
  expect(app.storage()["probe:quit-a"]).toBe("cleaned");
  expect(app.storage()["probe:quit-b"]).toBe("cleaned");
  app.dispose();
});

test("a service mounts once at the root with the Core and keeps running while the window is closed", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:placeholder-new");
  expect(text(app, "service-mounts:")).toBe("service-mounts:1 log:open:true");
  // Its views have no window to show in.
  expect(app.shows("id:service-view")).toBe(false);
  await app.window("main").pressClose();
  await app.waitUntil(() => !app.windowIds().includes("main"));
  await app.reopen();
  await app.waitFor("id:service");
  expect(text(app, "service-mounts:")).toBe("service-mounts:1 log:open:true,open:false,open:true");
  app.dispose();
});

test("activity follows the app's lifecycle and the main window", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:activity");
  // nsh.json's `version`, whatever the release line is.
  expect(text(app, "version:")).toMatch(/^version:\d+\.\d+\.\d+$/);
  expect(text(app, "life:")).toBe("life:active active:true visible:true focused:true actively:true");
  // Another app in front: still visible, not actively.
  await app.setLifecycle("inactive");
  await app.waitUntil(() => text(app, "life:") === "life:inactive active:false visible:true focused:true actively:false");
  await app.setLifecycle("background");
  await app.waitUntil(() => text(app, "life:") === "life:background active:false visible:false focused:true actively:false");
  await app.setLifecycle("active");
  await app.waitUntil(() => text(app, "life:") === "life:active active:true visible:true focused:true actively:true");
  // The main window closed: nothing of the app is visible.
  await app.window("main").pressClose();
  await app.waitUntil(() => !app.windowIds().includes("main"));
  await app.reopen();
  await app.waitFor("id:activity");
  expect(text(app, "life:")).toBe("life:active active:true visible:true focused:true actively:true");
  app.dispose();
});

test("shortcuts are the defaults: mod+, opens Settings, Ctrl+B toggles the sidebar", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:placeholder-new");
  expect(text(app, "settings:")).toBe(
    "settings:mod+, sidebar:ctrl+b index:mod+1,mod+2,mod+3,mod+4,mod+5,mod+6,mod+7,mod+8,mod+9",
  );
  await app.keyboard.press("mod+,");
  await app.waitFor("id:placeholder-settings");
  await app.keyboard.press("escape");
  await app.waitFor("id:placeholder-new");
  await app.keyboard.press("ctrl+b");
  await app.waitUntil(() => !app.shows("id:sidebar-frame"));
  app.dispose();
});

test("addSidePanelTabs adds tabs once and keeps the selected tab", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": SESSION_ROUTE } });
  await app.waitFor("id:placeholder-session");
  await app.keyboard.press("mod+l");
  await app.waitFor("id:side-panel");
  await app.press("id:add-tabs");
  await app.waitFor("text:Probe A");
  expect(app.count("text:Probe B")).toBe(1);
  expect(text(app, "added:")).toBe("added:3 same:true last:files");
  expect(app.shows("id:probe-tab-body")).toBe(false);
  app.dispose();
});

test("a session action error toasts until a surface shows it", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:placeholder-new");
  await app.press("id:fail-action");
  await app.waitFor("text:Creating probe failed: boom 1");
  expect(text(app, "pending:")).toBe("pending:- error:boom 1");
  await app.press("id:toggle-surface");
  await app.waitFor("id:error-surface");
  await app.press("id:fail-action");
  await app.waitUntil(() => text(app, "pending:") === "pending:- error:boom 2");
  expect(app.shows("text:Creating probe failed: boom 2")).toBe(false);
  app.dispose();
});

test("PageLayout corners: a page without the top-left corner has no traffic lights inset", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: {
      "@hoorse:app/last-route": JSON.stringify({ kind: "machine" }),
      "@hoorse:app/panel-state": JSON.stringify({ agentListOpen: false, focusModeEnabled: false, sidebarWidth: 320 }),
    },
  });
  await app.waitFor("id:left-header-text");
  const right = app.layout("id:right-pane");
  // Each header sits in its page's 16 pt content padding: the left page's 12 pt past the traffic lights' 78 pt, the
  // right page's 20 pt in.
  expect(app.layout("id:left-header-text")?.x).toBe(16 + 12 + 78);
  expect(app.layout("id:right-header-text")?.x).toBe((right?.x ?? 0) + 16 + 20);
  app.dispose();
});