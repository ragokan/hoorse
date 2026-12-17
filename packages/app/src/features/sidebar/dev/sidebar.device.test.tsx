// The sidebar on a real device, drawn (docs/mobile.md). One device at a time:
//   scripts/device-test.sh ios src/features/sidebar/dev/sidebar.device.test.tsx
//   scripts/device-test.sh android src/features/sidebar/dev/sidebar.device.test.tsx
// Screenshots go to artifacts/mobile/<platform>/sidebar-*.png.
import { type App, expect, open, test } from "nsh/test";
import { openDrawer } from "./drawer";

const FIXTURE_APP = "../../../../dev/FixtureApp.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const route = (app: App) => app.storage()[ROUTE_KEY] ?? "";

async function openOnDevice(): Promise<{ app: App; name: string }> {
  let opened: { app: App; name: string };
  try {
    opened = { app: await open(FIXTURE_APP, { platform: "android" }), name: "android" };
  } catch {
    opened = { app: await open(FIXTURE_APP, { platform: "ios" }), name: "ios" };
  }
  await opened.app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  return opened;
}

/** On a phone, open the drawer if it isn't open (it is at launch, and after a session opens it is closed again). */
async function showSidebar(app: App) {
  await openDrawer(app);
  await app.waitFor("id:sidebar-session-row-ses_fx_working", { timeout: 15_000 });
}

/** A finger on the row's title: a press on the row at the middle of its title's first characters. */
async function tapTitle(app: App, id: string) {
  const row = app.layout(`id:sidebar-session-row-${id}`)!;
  const title = app.layout(`id:sidebar-session-title-${id}`)!;
  await app.press(`id:sidebar-session-row-${id}`, {
    position: { x: title.x - row.x + Math.min(40, title.width / 2), y: title.y - row.y + title.height / 2 },
  });
}

test("a tap on a row's title opens its session (no hover card on touch takes it)", async () => {
  const { app, name } = await openOnDevice();
  await showSidebar(app);
  await app.wait(300);
  await app.screenshot(`artifacts/mobile/${name}/sidebar-rows.png`);
  await tapTitle(app, "ses_fx_working");
  await app.waitUntil(() => route(app).includes('"sessionId":"ses_fx_working"'));
  expect(app.count("id:workspace-hover-card")).toBe(0);
  // Another row's title, right after: a card left open by the first tap would take this one. On a phone the
  // drawer closed as the session opened; it settles before the menu button opens it again.
  await app.wait(600);
  await showSidebar(app);
  await app.wait(400);
  await tapTitle(app, "ses_fx_review");
  await app.waitUntil(() => route(app).includes('"sessionId":"ses_fx_review"'));
  app.dispose();
});

test("the row menu, the rename sheet and the Command Center, drawn", async () => {
  const { app, name } = await openOnDevice();
  await showSidebar(app);
  await app.press("id:sidebar-session-kebab-ses_fx_idle");
  await app.waitFor("id:sidebar-workspace-menu-rename-ses_fx_idle");
  await app.wait(400);
  await app.screenshot(`artifacts/mobile/${name}/sidebar-row-menu.png`);
  await app.press("id:sidebar-workspace-menu-rename-ses_fx_idle");
  await app.waitFor("id:sidebar-session-rename-modal-ses_fx_idle-input");
  await app.wait(500);
  await app.screenshot(`artifacts/mobile/${name}/sidebar-rename-sheet.png`);
  await app.press("id:sidebar-session-rename-modal-ses_fx_idle-cancel");
  await app.waitUntil(() => !app.shows("id:sidebar-session-rename-modal-ses_fx_idle-input"));
  // The sheet leaves the drawer open on a phone; Settings' Search button opens the Command Center.
  await app.waitFor("id:sidebar-settings");
  await app.press("id:sidebar-settings");
  await app.waitFor("id:settings-search");
  await app.press("id:settings-search");
  await app.waitFor("id:command-center-input");
  await app.wait(600);
  await app.screenshot(`artifacts/mobile/${name}/command-center.png`);
  app.dispose();
});

// The phone's touch floor (goodie 04): the footer icons are 44 dp boxes themselves; the drawer's nav rows are 40 dp
// boxes with 2 dp of vertical slop, so both take a press in their outer 6 dp. Phone only: the Mac and the iPad keep
// their own press areas.
test("the touch floor: a press 6 dp inside the Settings icon's right edge opens Settings", async () => {
  const app = await open(FIXTURE_APP, { platform: "android" });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await showSidebar(app);
  const settings = app.layout("id:sidebar-settings")!;
  await app.press("id:sidebar-settings", { position: { x: settings.width - 6, y: settings.height / 2 } });
  await app.waitFor("text:Saved hosts", { timeout: 10_000 });
  app.dispose();
});

test("the touch floor: a press 6 dp inside the Machine row's bottom edge opens Machine", async () => {
  const app = await open(FIXTURE_APP, { platform: "android" });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await showSidebar(app);
  const machine = app.layout("id:sidebar-machine")!;
  await app.press("id:sidebar-machine", { position: { x: machine.width / 2, y: machine.height - 6 } });
  await app.waitUntil(() => /"kind"\s*:\s*"machine"/.test(route(app)), { timeout: 10_000 });
  app.dispose();
});

// The touch floor must not steal from a neighbour (goodie 04B fix): the 44 dp footer boxes stay clear of every other
// pressable, and a press in a nav row's own 40 dp box opens that row (its 2 dp slop overlaps the next row's by 4 dp,
// each tap landing on one). A press at Add project's right edge opens Add project, not Usage.
test("the touch floor: a press in the History row's bottom 4 dp opens History, not Automations", async () => {
  const app = await open(FIXTURE_APP, { platform: "android" });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await showSidebar(app);
  const history = app.layout("id:sidebar-history")!;
  await app.press("id:sidebar-history", { position: { x: history.width / 2, y: history.height - 4 } });
  await app.waitUntil(() => /"kind"\s*:\s*"history"/.test(route(app)), { timeout: 10_000 });
  app.dispose();
});

test("the touch floor: a press 6 dp inside the Usage icon's top edge opens Usage", async () => {
  const app = await open(FIXTURE_APP, { platform: "android" });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await showSidebar(app);
  const usage = app.layout("id:sidebar-usage-icon")!;
  await app.press("id:sidebar-usage-icon", { position: { x: usage.width / 2, y: 6 } });
  await app.waitFor("id:usage-modal-body", { timeout: 10_000 });
  app.dispose();
});

test("the touch floor: a press 2 dp inside the Add project icon's right edge opens Add project, not Usage", async () => {
  const app = await open(FIXTURE_APP, { platform: "android" });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await showSidebar(app);
  const add = app.layout("id:sidebar-add-project")!;
  await app.press("id:sidebar-add-project", { position: { x: add.width - 2, y: add.height / 2 } });
  await app.waitUntil(() => /"kind"\s*:\s*"new"/.test(route(app)), { timeout: 10_000 });
  expect(app.shows("id:usage-modal-body")).toBe(false);
  app.dispose();
});

// Strip mode (a window under 600 dp tall) shows the nav as a horizontal strip of icon buttons: contiguous
// horizontally, with clear space above and below. The strip's slop is vertical only, so a press at the
// History button's right edge opens History and a press 6 dp above it reaches it. The device harness fills
// the screen, so strip mode needs a short wm size (the 411short runner token); at native height there is
// no strip and these tests skip.
async function stripHistory(app: App) {
  await app.waitFor("id:sidebar-nav-strip", { timeout: 3_000 }).catch(() => undefined);
  return app.shows("id:sidebar-nav-strip") ? app.layout("id:sidebar-history")! : null;
}

test("the touch floor: a press 2 dp inside the History strip button's right edge opens History", async () => {
  const app = await open(FIXTURE_APP, { platform: "android" });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await showSidebar(app);
  const history = await stripHistory(app);
  if (!history) { app.dispose(); return; }
  await app.press("id:sidebar-history", { position: { x: history.width - 2, y: history.height / 2 } });
  await app.waitUntil(() => /"kind"\s*:\s*"history"/.test(route(app)), { timeout: 10_000 });
  app.dispose();
});

test("the touch floor: a press 6 dp above the History strip button opens History", async () => {
  const app = await open(FIXTURE_APP, { platform: "android" });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await showSidebar(app);
  const history = await stripHistory(app);
  if (!history) { app.dispose(); return; }
  await app.press("id:sidebar-history", { position: { x: history.width / 2, y: -6 } });
  await app.waitUntil(() => /"kind"\s*:\s*"history"/.test(route(app)), { timeout: 10_000 });
  app.dispose();
});

// The compact drawer's nav rows are 40 pt on a 40 pt pitch, each with 2 pt of vertical slop lifting its press area
// to the 44 pt touch floor (drawer-compact): a press 1 dp below the Machine row's frame, and one 1 dp above New
// session's, still press them.
test("the touch floor: presses 1 dp outside the drawer's 40 pt nav rows still press them", async () => {
  const app = await open(FIXTURE_APP, { platform: "android" });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await showSidebar(app);
  const machine = app.layout("id:sidebar-machine")!;
  expect(Math.abs(machine.height - 40)).toBeLessThan(0.5);
  await app.press("id:sidebar-machine", { position: { x: machine.width / 2, y: machine.height + 1 } });
  await app.waitUntil(() => /"kind"\s*:\s*"machine"/.test(route(app)), { timeout: 10_000 });
  await app.wait(600);
  await showSidebar(app);
  const fresh = app.layout("id:sidebar-new-agent")!;
  expect(Math.abs(fresh.height - 40)).toBeLessThan(0.5);
  await app.press("id:sidebar-new-agent", { position: { x: fresh.width / 2, y: -1 } });
  await app.waitUntil(() => /"kind"\s*:\s*"new"/.test(route(app)), { timeout: 10_000 });
  app.dispose();
});
