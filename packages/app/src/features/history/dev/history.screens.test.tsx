// Real mobile rendering (the script supplies the device's viewport):
// scripts/device-test.sh ios|android src/features/history/dev/history.screens.test.tsx
import { open, test } from "nsh/test";

const ENTRY = "../../../../dev/MobileFixtureApp.tsx";

test("history search: one tap on a result opens it (keyboard up)", async () => {
  const app = await open(ENTRY, { storage: { "@hoorse:app/last-route": JSON.stringify({ kind: "session", sessionId: "ses_fx_idle", hostId: "local" }) }, colorScheme: "dark" });
  await app.waitFor("id:message-input", { timeout: 10000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10000 });
  await app.press("id:header-menu-button");
  await app.waitFor("id:sidebar-history", { timeout: 10000 });
  await app.press("id:sidebar-history");
  await app.waitFor("id:sessions-content", { timeout: 10000 });
  await app.type("id:sessions-search-input", "webhook");
  await app.waitFor("id:session-ses_fx_archived_failed");
  await app.wait(450);
  await app.screenshot("artifacts/mobile/android/history-search-before.png");
  // One tap while the keyboard is up must open the session.
  // Regression: the results List (keyboardShouldPersistTaps default) ate the tap to dismiss the keyboard instead.
  await app.press("id:session-ses_fx_archived_failed");
  await app.waitFor("id:session-header", { timeout: 10000 });
  await app.wait(450);
  await app.screenshot("artifacts/mobile/android/history-search-after.png");
  app.dispose();
}, 120000);
