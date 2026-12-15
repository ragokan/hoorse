// Real mobile rendering (the script supplies the device's viewport):
// scripts/device-test.sh ios|android src/features/new-session/project-picker.screens.test.tsx
import { open, test } from "nsh/test";

const ENTRY = "../../../dev/MobileFixtureApp.tsx";

test("project picker search: one tap on a result picks it (keyboard up)", async () => {
  const app = await open(ENTRY, { storage: { "@hoorse:app/last-route": JSON.stringify({ kind: "new", hostId: "local" }) }, colorScheme: "dark" });
  await app.waitFor("id:message-input", { timeout: 10000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10000 });
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]));
  const drawer = "id:mobile-panel-agent-list";
  if (app.count(drawer) > 0) {
    await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 1);
    await app.waitFor("id:sidebar-close");
    await app.press("id:sidebar-close");
    await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 0);
  }
  await app.press("id:new-workspace-project-picker-trigger");
  await app.waitFor("id:new-workspace-project-picker-search", { timeout: 10000 });
  await app.type("id:new-workspace-project-picker-search", "harb");
  await app.waitFor("id:new-workspace-project-picker-option-srv_fixture:prj_harbor");
  await app.wait(450);
  await app.screenshot("artifacts/mobile/android/project-picker-search-before.png");
  // One tap while the keyboard is up must pick the project and close the picker.
  // Regression: the combobox results Scroll (keyboardShouldPersistTaps default) ate the tap to dismiss the keyboard instead.
  await app.press("id:new-workspace-project-picker-option-srv_fixture:prj_harbor");
  await app.waitUntil(() => !app.shows("id:new-workspace-project-picker-search"), { timeout: 10000 });
  await app.wait(450);
  await app.screenshot("artifacts/mobile/android/project-picker-search-after.png");
  app.dispose();
}, 120000);
