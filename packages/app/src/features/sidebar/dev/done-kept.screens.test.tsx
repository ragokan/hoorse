// Frames for a collapsed Done group with a selected Done chat: the sidebar at 1200 x 800, and a phone-width
// window (390 x 844, the drawer open). Both scroll the list to its foot, where Done is. Headless Chrome (no window):
//   nsh test --target web src/features/sidebar/dev/done-kept.screens.test.tsx
// Frames land in packages/app/artifacts/ as sidebar-done-desktop.png and sidebar-done-phone.png.
import { open, test } from "nsh/test";
import { openDrawer } from "./drawer";

const ENTRY = "./Entry.tsx";
const LAST_ROUTE = "@hoorse:app/last-route";
const DONE_CHAT = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_done" });

test("desktop: the Done group collapsed while a Done chat is selected", async () => {
  const app = await open(ENTRY, {
    platform: "macos" as const,
    width: 1200,
    height: 800,
    storage: { [LAST_ROUTE]: DONE_CHAT },
  });
  await app.waitFor("id:sidebar-status-group-done", { timeout: 15_000 });
  await app.scroll("id:sidebar-scroll", 2000);
  await app.wait(600);
  await app.screenshot("artifacts/sidebar-done-desktop.png");
  app.dispose();
}, 120_000);

test("phone width: the drawer with Done collapsed while a Done chat is selected", async () => {
  // The web target takes a desktop platform only; a 390 pt viewport is the phone layout (isCompact is width-based).
  const app = await open(ENTRY, {
    platform: "macos" as const,
    width: 390,
    height: 844,
    storage: { [LAST_ROUTE]: DONE_CHAT },
  });
  await app.waitFor("id:sidebar-status-group-done", { timeout: 15_000 });
  await openDrawer(app);
  await app.scroll("id:sidebar-scroll", 2000);
  await app.wait(600);
  await app.screenshot("artifacts/sidebar-done-phone.png");
  app.dispose();
}, 120_000);
