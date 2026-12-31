// Real mobile rendering (the script supplies the device's viewport):
// scripts/device-test.sh ios|android src/features/add-project/dev/add-project.screens.test.tsx
import { type App, open, test } from "nsh/test";
import { createShot } from "../../../testing/screenshot";

const ENTRY = "../../../../dev/MobileFixtureApp.tsx";
const ROUTE = "@hoorse:app/last-route";
const HOME = "/Users/demo";
const pathRow = (path: string) => `id:add-project-flow-path-${encodeURIComponent(path)}`;

const shot = createShot(450, (app, name: string) => `artifacts/mobile/${app.storage()["harness.platform"]}/add-project-${name}.png`);

test("directory search: one tap on Open this path opens it (keyboard up)", async () => {
  using app = await open(ENTRY, { storage: { [ROUTE]: JSON.stringify({ kind: "new", hostId: "local" }) }, colorScheme: "dark" });
  await app.waitFor("id:message-input", { timeout: 10000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10000 });
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]));
  const drawer = "id:mobile-panel-agent-list";
  if (app.count(drawer) > 0) {
    await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 1);
    await app.waitFor("id:sidebar-close");
    await app.press("id:sidebar-close");
    await app.waitUntil(() => (app.viewStyle(drawer)?.effectiveOpacity ?? 0) === 0);
  }
  await app.press("id:new-workspace-project-picker-trigger");
  await app.waitFor("id:new-workspace-project-picker-add-project");
  await app.press("id:new-workspace-project-picker-add-project");
  await app.waitFor("id:add-project-flow-page-method");
  await app.press("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-page-directory-search");
  await app.waitFor("id:add-project-flow-input");
  const custom = `${HOME}/code/harbor-api`;
  await app.type("id:add-project-flow-input", custom);
  await app.waitFor(pathRow(custom));
  await shot(app, "openpath-before");
  // One tap while the keyboard is up must open the path and land on New session there.
  // Regression: the results List (keyboardShouldPersistTaps default) ate the tap to dismiss the keyboard instead.
  await app.press(pathRow(custom));
  await app.waitFor("id:new-workspace-screen", { timeout: 10000 });
  await app.waitUntil(() => app.count("id:add-project-flow-results") === 0);
  await shot(app, "openpath-after");
}, 120000);
