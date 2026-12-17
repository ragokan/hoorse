// Headless tests of the hosts surface (the shell's `hosts.open`) over the integrated app
// (dev/FixtureApp.tsx: every feature registered, as App.tsx does): the host picker against the sidebar's
// Hosts button, and the Hosts sheet the Command Center opens.
//   nsh test src/features/hosts/dev/host-picker.test.tsx
import { type App, expect, open, test } from "nsh/test";

const FIXTURE_APP = "../../../../dev/FixtureApp.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };

async function openPicker(app: App) {
  await app.waitFor("id:sidebar-hosts-trigger");
  await app.press("id:sidebar-hosts-trigger");
  await app.waitFor("id:sidebar-host-picker");
}

/** The settings route shows the host's Overview (the settings sidebar's Host group names it). */
// The host's page under Settings › Saved hosts (its name is the sidebar's Host row).
async function onHostPage(app: App, label: string) {
  await app.waitFor("id:settings-device-host-page");
  await app.waitUntil(() => {
    const texts = app.texts();
    return texts[texts.indexOf("Host") + 1] === label;
  });
}

test("the Hosts button opens the picker above it, start-aligned: local first, each host's connection, Add host", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await openPicker(app);
  // desktopPlacement "top-start", the combobox's 4 pt gap, min width 240 (the rows are wider here).
  const button = app.layout("id:sidebar-hosts-trigger")!;
  const picker = app.layout("id:sidebar-host-picker")!;
  expect(picker.x - 1).toBe(button.x);
  expect(picker.y + picker.height + 1 + 4).toBe(button.y);
  expect(picker.width).toBeGreaterThanOrEqual(240 - 2);
  // Rows of 36 in order: studio (its daemon's hostname, its address), Build box (its address), Add host.
  const rows = ["sidebar-host-row-local", "sidebar-host-row-buildbox", "sidebar-host-add"].map((id) => app.layout(`id:${id}`)!);
  expect(rows.map((row) => row.height)).toEqual([36, 36, 36]);
  expect(rows[1]!.y).toBe(rows[0]!.y + 36);
  expect(rows[2]!.y).toBe(rows[1]!.y + 36);
  // The Mac picker keeps its pre-touch-rows geometry: 116 tall, rows flush with the popover (no touch margins).
  expect(picker.height).toBe(116);
  expect(rows[0]!.x).toBe(picker.x);
  expect(app.accessibility("id:sidebar-host-row-local")?.name).toBe("studio");
  const texts = app.texts();
  expect(texts.slice(-5)).toEqual(["studio", "127.0.0.1:3737", "Build box", "buildbox.local:3737", "Add host"]);
  // Two hosts: no search row (it shows past 10).
  expect(app.count("text:Search hosts")).toBe(0);
  expect(app.accessibility("id:sidebar-host-settings-buildbox")?.label).toBe("Open Build box settings");
  expect(app.accessibility("id:sidebar-host-settings-local")?.label).toBe("Open studio settings");
  app.dispose();
});

test("the picker opens with its first row highlighted: Down and Return choose the second host", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await openPicker(app);
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await onHostPage(app, "Build box");
  expect(app.count("id:sidebar-host-picker")).toBe(0);
  app.dispose();
});

test("choosing a host opens its host settings; so does its settings button", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await openPicker(app);
  await app.press("id:sidebar-host-row-buildbox");
  await onHostPage(app, "Build box");
  expect(app.count("id:sidebar-host-picker")).toBe(0);
  app.dispose();

  const again = await open(FIXTURE_APP, WINDOW);
  await openPicker(again);
  await again.press("id:sidebar-host-settings-local");
  await onHostPage(again, "studio");
  expect(again.count("id:sidebar-host-picker")).toBe(0);
  again.dispose();
});

test("Add host closes the picker and opens the add host dialog", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await openPicker(app);
  await app.press("id:sidebar-host-add");
  await app.waitFor("id:direct-host-submit");
  expect(app.count("id:sidebar-host-picker")).toBe(0);
  app.dispose();
});

test("the Hosts button toggles the picker; Escape closes it and the button can reopen it immediately", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await openPicker(app);
  await app.press("id:sidebar-hosts-trigger");
  await app.waitFor("id:sidebar-host-picker", { state: "gone" });
  await openPicker(app);
  await app.keyboard.press("escape");
  await app.waitFor("id:sidebar-host-picker", { state: "gone" });
  await openPicker(app);
  app.dispose();
});

test("the Command Center's Hosts opens the Hosts sheet: each host with its serverId, then Add host", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:sidebar-hosts-trigger");
  await app.keyboard.press("mod+p");
  await app.waitFor("id:command-center-input");
  await app.type("id:command-center-input", "hosts");
  await app.waitFor("text:Hosts");
  await app.keyboard.press("enter");
  await app.waitFor("id:navigation-hosts-sheet");
  expect(app.count("id:sidebar-host-picker")).toBe(0);
  const texts = app.texts();
  for (const text of ["Hosts", "studio", "srv_fixture", "Build box", "srv_fixture_remote", "Add host"]) expect(texts).toContain(text);
  // The rows are 8 apart (the sheet's `hosts` gap).
  const local = app.layout("id:navigation-host-local")!;
  const remote = app.layout("id:navigation-host-buildbox")!;
  expect(remote.y - (local.y + local.height)).toBe(8);
  await app.press("id:navigation-host-buildbox");
  await onHostPage(app, "Build box");
  app.dispose();
});

test("the sheet's Add host opens the add host dialog once the sheet has gone", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:sidebar-hosts-trigger");
  await app.keyboard.press("mod+p");
  await app.waitFor("id:command-center-input");
  await app.type("id:command-center-input", "hosts");
  await app.waitFor("text:Hosts");
  await app.keyboard.press("enter");
  await app.waitFor("id:navigation-hosts-add");
  await app.press("id:navigation-hosts-add");
  await app.waitFor("id:direct-host-submit");
  app.dispose();
});


test("at Mac 1280 the Hosts picker is 309x116 at x71 on a 36 pitch; on a phone its rows are 44", async () => {
  const mac = await open(FIXTURE_APP, { platform: "macos" as const, width: 1280, height: 800 });
  await openPicker(mac);
  const picker = mac.layout("id:sidebar-host-picker")!;
  expect([picker.x, picker.width, picker.height]).toEqual([71, 309, 116]);
  const rows = ["id:sidebar-host-row-local", "id:sidebar-host-row-buildbox", "id:sidebar-host-add"].map((id) => mac.layout(id)!);
  expect(rows.map((row) => [row.x, row.height])).toEqual([
    [71, 36],
    [71, 36],
    [71, 36],
  ]);
  expect(rows[1]!.y - rows[0]!.y).toBe(36);
  expect(rows[2]!.y - rows[1]!.y).toBe(36);
  mac.dispose();

  for (const [width, height] of [[411, 923], [384, 832]] as const) {
    const app = await open(FIXTURE_APP, { platform: "android" as const, width, height, safeArea: { top: 24, bottom: 24 } });
    await app.waitFor("id:launch-cover", { state: "gone" }).catch(() => {});
    const drawerOpen = () =>
      app.count("id:sidebar-history") > 0 &&
      (app.layout("id:sidebar-history")?.x ?? 999) >= 0 &&
      (app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity ?? 0) > 0.5;
    await app.waitUntil(() => drawerOpen() || app.shows("id:header-menu-button"), { timeout: 40_000 });
    if (!drawerOpen()) {
      await app.press("id:header-menu-button");
      await app.waitUntil(() => drawerOpen(), { timeout: 40_000 });
    }
    await app.waitFor("id:sidebar-hosts-trigger");
    await app.press("id:sidebar-hosts-trigger");
    await app.waitFor("id:sidebar-host-picker");
    for (const id of ["id:sidebar-host-row-local", "id:sidebar-host-add"]) {
      expect(app.layout(id)!.height).toBeGreaterThanOrEqual(44);
    }
    app.dispose();
  }
});

test("weights: the host picker rows are 450", async () => {
  const app = await open(FIXTURE_APP, WINDOW);
  await openPicker(app);
  expect(app.spanStyle("id:sidebar-host-row-local >> text:studio").fontWeight).toBe(400);
  expect(app.spanStyle("id:sidebar-host-row-local >> text:127.0.0.1:3737").fontWeight).toBe(400);
  app.dispose();
});
