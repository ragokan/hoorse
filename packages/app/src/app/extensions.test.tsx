// Headless tests of the shell's hooks for features: modifier keys, the overlay layer, the side
// panel's close guard and the new route's folder.
import { expect, open, test } from "nsh/test";

const ENTRY = "./testing/extensions-app.tsx";
const FIXTURE_APP = "./testing/fixture-app.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 1200, height: 800 };
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });

test("modifierKeys follows the keys held; the badges show 150 ms after Command, not with Shift", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:placeholder-new");
  expect(app.shows("text:meta:false shift:false alt:false ctrl:false")).toBe(true);

  await app.keyboard.down("mod");
  await app.hover("id:screen-header");
  await app.waitFor("text:meta:true shift:false alt:false ctrl:false");
  await app.wait(200);
  await app.waitFor("text:badges:on");

  // Shift while Command is held hides them until Command goes down again.
  await app.keyboard.down("shift");
  await app.hover("id:mods");
  await app.waitFor("text:badges:off");
  await app.keyboard.up("shift");
  await app.hover("id:screen-header");
  await app.wait(200);
  expect(app.shows("text:badges:on")).toBe(false);

  await app.keyboard.up("mod");
  await app.hover("id:mods");
  await app.waitFor("text:meta:false shift:false alt:false ctrl:false");
  await app.keyboard.down("mod");
  await app.hover("id:screen-header");
  await app.wait(200);
  await app.waitFor("text:badges:on");
  await app.keyboard.up("mod");
  await app.hover("id:mods");
  await app.waitFor("text:badges:off");
  app.dispose();
});

test("every registerOverlay registration renders", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:overlay-a");
  expect(app.shows("id:overlay-b")).toBe(true);
  app.dispose();
});

test("closing a tab runs the kind's beforeClose, which may keep it", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": SESSION_ROUTE } });
  await app.waitFor("id:placeholder-session");
  await app.press("id:open-probe");
  await app.waitFor("id:probe-tab-body");

  // ⌘W: the kind's own question → Keep probe keeps it. No "Unsaved changes" prompt any more.
  await app.keyboard.press("mod+w");
  await app.waitFor("text:Close probe?");
  expect(app.shows("text:Unsaved changes")).toBe(false);
  await app.press("text:Keep probe");
  await app.waitUntil(() => !app.shows("text:Close probe?"));
  expect(app.shows("id:probe-tab-body")).toBe(true);

  // Yes: the tab goes and Files shows again.
  await app.keyboard.press("mod+w");
  await app.waitFor("text:Close probe?");
  await app.press("text:Close probe");
  await app.waitUntil(() => !app.shows("id:probe-tab-body"));
  app.dispose();
});

test("a new route with a folder survives a relaunch", async () => {
  const route = JSON.stringify({ kind: "new", hostId: "local", folder: "/Users/me/code/app" });
  const app = await open(FIXTURE_APP, { ...WINDOW, storage: { "@hoorse:app/last-route": route } });
  // A text selector that starts with "/" reads as a regex: compare the texts instead.
  await app.waitUntil(() => app.texts().includes("/h/local/new?folder=%2FUsers%2Fme%2Fcode%2Fapp"));
  app.dispose();
});