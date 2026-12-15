// Headless tests of the shell (src/app). The fixture entry is the app over src/core's fixture Core
// (hosts "local" and "buildbox", synthetic sessions), so no daemon is needed.
import { expect, open, test } from "nsh/test";

const FIXTURE_APP = "./src/app/testing/fixture-app.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const SESSION_LINK = "hoorse://h/local/s/ses_fx_idle";

test("App.tsx opens the main window with the three-column shell", async () => {
  const app = await open("./App.tsx", WINDOW);
  await app.waitFor("id:app-shell");
  expect(app.windowIds()).toContain("main");
  expect(app.shows("id:sidebar-frame")).toBe(true);
  // The docked sidebar owns the top-left corner: its chrome row carries the toggle, not the window's.
  expect(app.shows("id:sidebar-chrome-row")).toBe(true);
  expect(app.shows("id:window-sidebar-toggle")).toBe(false);
  app.dispose();
});

// A local daemon exists only in the Mac app: a phone
// or a tablet has no local host, so with no saved host it opens on the welcome screen. At a tablet's width the docked
// sidebar registers its actions while the window's content is made; that must not make the content again.
for (const [os, width, height] of [["android", 412, 915], ["android", 1024, 1366], ["ios", 1024, 1366]] as const) {
  test(`App.tsx on ${os} at ${width} pt: no local host, so a first launch shows the welcome screen`, async () => {
    const app = await open("./App.tsx", { platform: os, width, height });
    await app.waitFor("text:Welcome to Hoorse");
    expect(app.shows("text:This Mac")).toBe(false);
    app.dispose();
  });
}

test("startup opens New session on the first host, then the last route on the next launch", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:placeholder-new");
  await app.openWithUrl(SESSION_LINK);
  await app.waitFor("id:placeholder-session");
  await app.waitUntil(() => (app.storage()["@hoorse:app/last-route"] ?? "").includes("ses_fx_idle"));
  const saved = app.storage();
  app.dispose();

  const again = await open(FIXTURE_APP, { ...WINDOW, storage: saved });
  await again.waitFor("id:placeholder-session");
  again.dispose();
});

test("the sidebar collapses and expands from its toggle and Ctrl+B, and keeps its state", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:placeholder-new");
  // 304 (DEFAULT_SIDEBAR_WIDTH) with its right border: the panel is 303, the border the 1 pt of NSH's split handle
  // (layout/Shell.tsx).
  expect(app.layout("id:sidebar")?.width).toBe(303);
  // Docked: the header leaves the traffic lights to the sidebar.
  expect(app.shows("id:sidebar-chrome-row")).toBe(true);

  await app.press("label:Close menu");
  await app.waitUntil(() => !app.shows("id:sidebar-frame"));
  // The main column now holds the top-left corner: its header pads past the traffic lights.
  expect(app.layout("id:main-column")?.x).toBe(0);
  await app.waitUntil(() => (app.storage()["@hoorse:app/panel-state"] ?? "").includes('"agentListOpen":false'));

  await app.keyboard.press("ctrl+b");
  await app.waitFor("id:sidebar-frame");
  expect(app.layout("id:sidebar")?.width).toBe(303);
  app.dispose();
});

test("the sidebar width is restored from storage and clamped", async () => {
  const app = await open(FIXTURE_APP, {
    ...WINDOW,
    storage: { "@hoorse:app/panel-state": JSON.stringify({ agentListOpen: true, focusModeEnabled: false, sidebarWidth: 900 }) },
  });
  await app.waitFor("id:placeholder-new");
  await app.waitUntil(() => app.layout("id:sidebar")?.width === 599);
  app.dispose();
});

test("routes switch: settings toggles with Cmd+, and closes with Escape back to where it opened", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:placeholder-new");
  await app.openWithUrl(SESSION_LINK);
  await app.waitFor("id:placeholder-session");

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-hosts");
  await app.waitFor("text:Saved hosts");
  // Settings routes have no sidebar.
  expect(app.shows("id:sidebar-frame")).toBe(false);
  expect(app.shows("id:window-sidebar-toggle")).toBe(false);

  await app.keyboard.press("escape");
  await app.waitFor("id:placeholder-session");
  expect(app.shows("id:sidebar-frame")).toBe(true);

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-hosts");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:placeholder-session");
  app.dispose();
});

test("shortcuts fire actions: Cmd+L opens the side panel on a session, Cmd+Shift+F enters focus mode", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:placeholder-new");
  await app.openWithUrl(SESSION_LINK);
  await app.waitFor("id:placeholder-session");
  expect(app.shows("id:side-panel")).toBe(false);

  await app.keyboard.press("mod+l");
  await app.waitFor("id:side-panel");
  // 400 with its left border (the 1 pt of NSH's split handle before the panel).
  expect(app.layout("id:side-panel-column")?.width).toBe(399);
  await app.waitFor("id:side-panel-tab-files");

  // The Changes tab and its ⇧⌘G are gone: Files is the only fixed tab.
  expect(app.shows("id:side-panel-tab-changes")).toBe(false);
  await app.keyboard.press("mod+shift+g");
  await app.wait(100);
  expect(app.shows("id:side-panel-tab-changes")).toBe(false);
  expect(app.storage()["@hoorse:app/side-panel"] ?? "").not.toContain('"changes"');

  // Focus mode hides both columns on a session route.
  await app.keyboard.press("mod+shift+f");
  await app.waitUntil(() => !app.shows("id:sidebar-frame") && !app.shows("id:side-panel"));
  await app.keyboard.press("mod+shift+f");
  await app.waitFor("id:sidebar-frame");
  await app.waitFor("id:side-panel");

  await app.keyboard.press("mod+l");
  await app.waitUntil(() => !app.shows("id:side-panel"));
  app.dispose();
});

test("closing the window keeps the app running; the Dock brings it back", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:placeholder-new");
  await app.window("main").pressClose();
  await app.waitUntil(() => !app.windowIds().includes("main"));
  await app.reopen();
  await app.waitUntil(() => app.windowIds().includes("main"));
  await app.waitFor("id:placeholder-new");
  app.dispose();
});

test("there is one window: mod+shift+n opens no second window", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:placeholder-new");
  await app.keyboard.press("mod+shift+n");
  expect(app.windowIds()).toEqual(["main"]);
  app.dispose();
});

test("with the window closed, a session link brings it back", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:placeholder-new");
  await app.window("main").pressClose();
  await app.waitUntil(() => !app.windowIds().includes("main"));
  await app.openWithUrl(SESSION_LINK);
  await app.waitUntil(() => app.windowIds().includes("main"));
  app.dispose();
});

test("the launch clears stored placements of windows other than main, and keeps the rest", async () => {
  const app = await open(FIXTURE_APP, {
    ...WINDOW,
    storage: { "nsh.window:window-2": "{}", "nsh.window:window-7": "{}", "keep-me": "1" },
  });
  await app.waitFor("id:placeholder-new");
  await app.waitUntil(() => !Object.keys(app.storage()).some((key) => key.startsWith("nsh.window:window-")));
  expect(app.storage()["keep-me"]).toBe("1");
  app.dispose();
});
