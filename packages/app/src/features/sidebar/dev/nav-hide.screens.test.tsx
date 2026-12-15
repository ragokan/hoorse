// Frames for the restored sidebar nav hiding (sidebarNavItems): the Mac sidebar before and after
// hiding History and Search, Settings > Appearance > Sidebar, and the phone drawer at 384 dp.
// Run each target separately (the other target's open fails and the test stands down):
//   nsh test --target macos src/features/sidebar/dev/nav-hide.screens.test.tsx
//   scripts/device-test.sh android src/features/sidebar/dev/nav-hide.screens.test.tsx  (or the 5556 runner)
import { expect, open, test } from "nsh/test";
import { openDrawer } from "./drawer";

const SIDEBAR_ENTRY = "./Entry.tsx";
const SETTINGS_ENTRY = "../../settings/dev/Entry.tsx";
const FIXTURE_APP = "../../../../dev/FixtureApp.tsx";
const hiddenStorage = (hidden: readonly string[]) => ({
  "@hoorse:app-settings": JSON.stringify({ sidebarNavItems: hidden.map((key) => ({ key, visible: false })) }),
});

test("Mac sidebar: before, and after hiding History and Search", async () => {
  let before;
  try {
    before = await open(SIDEBAR_ENTRY, { platform: "macos" as const, width: 1200, height: 800 });
  } catch {
    return;
  }
  await before.waitFor("id:sidebar-history");
  await before.wait(400);
  await before.screenshot("artifacts/navhide-mac-before.png");
  before.dispose();

  const after = await open(SIDEBAR_ENTRY, {
    platform: "macos" as const,
    width: 1200,
    height: 800,
    storage: hiddenStorage(["search", "history"]),
  });
  await after.waitFor("id:sidebar-machine");
  expect(after.count("id:sidebar-search")).toBe(0);
  expect(after.count("id:sidebar-history")).toBe(0);
  await after.wait(400);
  await after.screenshot("artifacts/navhide-mac-after.png");
  after.dispose();
}, 120000);

test("Mac Settings > Appearance > Sidebar: the toggles", async () => {
  let app;
  try {
    app = await open(SETTINGS_ENTRY, {
      platform: "macos" as const,
      width: 1200,
      height: 1050,
      storage: {
        "@hoorse:dev/settings-route": JSON.stringify({ kind: "settings", page: "appearance" }),
        ...hiddenStorage(["search"]),
      },
    });
  } catch {
    return;
  }
  await app.waitFor("id:sidebar-nav-toggle-history");
  expect(app.accessibility("id:sidebar-nav-toggle-search")?.checked).toBe("false");
  expect(app.accessibility("id:sidebar-nav-toggle-history")?.checked).toBe("true");
  await app.scroll("id:settings-detail-pane", 600);
  await app.wait(400);
  await app.screenshot("artifacts/navhide-mac-settings.png");
  app.dispose();
}, 120000);

test("phone drawer at this width: History and Search hidden, the rest in place", async () => {
  let app;
  try {
    app = await open(FIXTURE_APP, { platform: "android" as const, storage: hiddenStorage(["search", "history"]) });
  } catch {
    return;
  }
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await openDrawer(app);
  await app.waitFor("id:sidebar-machine", { timeout: 15_000 });
  expect(app.count("id:sidebar-search")).toBe(0);
  expect(app.count("id:sidebar-history")).toBe(0);
  await app.wait(400);
  await app.screenshot("artifacts/mobile/android/navhide-drawer.png");
  app.dispose();
}, 120000);
