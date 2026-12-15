// Frames for the sidebar session-row spacing: the same fixture at desktop width and at phone width
// (412x915: the compact drawer layout), before and after the row padding grew.
//   nsh test --target web src/features/sidebar/dev/spacing.screens.test.tsx
//   scripts/device-test.sh android src/features/sidebar/dev/spacing.screens.test.tsx
import { open, test } from "nsh/test";
import { openDrawer } from "./drawer";

const ENTRY = "./Entry.tsx";

test("sidebar spacing frames: desktop and phone width, same fixture", async () => {
  const desktop = await open(ENTRY, { platform: "macos" as const, width: 1200, height: 800 });
  await desktop.waitFor("id:sidebar-session-row-ses_fx_idle", { timeout: 15_000 });
  await desktop.wait(400);
  await desktop.screenshot("artifacts/sidebar-spacing/desktop.png");
  desktop.dispose();

  // On the web target the android platform is unsupported: at 412 pt wide the compact layout gives
  // the phone drawer (touch sizing) there too. On a device this open takes the android platform.
  let phone;
  try {
    phone = await open(ENTRY, { platform: "android" as const, width: 412, height: 915 });
  } catch {
    phone = await open(ENTRY, { width: 412, height: 915 });
  }
  await openDrawer(phone);
  await phone.waitFor("id:sidebar-session-row-ses_fx_idle", { timeout: 15_000 });
  await phone.wait(400);
  await phone.screenshot("artifacts/sidebar-spacing/phone.png");
  phone.dispose();
}, 120000);
