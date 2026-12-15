// Real-device visual check for Machine, Automations, Usage and Add Project on iPad simulator & Android emulator:
//   scripts/device-test.sh ios src/features/machine/dev/mobile.device.test.tsx
//   scripts/device-test.sh android src/features/machine/dev/mobile.device.test.tsx
// Screenshots go to artifacts/mobile/<platform>/*.png.
import { type App, open, test } from "nsh/test";
import { openDrawer } from "../../sidebar/dev/drawer";

const FIXTURE_APP = "../../../../dev/FixtureApp.tsx";
const ADD_PROJECT_ENTRY = "../../add-project/dev/Entry.tsx";

async function openEntry(entry: string, storage?: Record<string, string>): Promise<{ app: App; name: string }> {
  let opened: { app: App; name: string };
  try {
    opened = { app: await open(entry, { platform: "android", storage }), name: "android" };
  } catch {
    opened = { app: await open(entry, { platform: "ios", storage }), name: "ios" };
  }
  return opened;
}

test("Machine, Automations and Usage modal rendered on device", async () => {
  const { app, name } = await openEntry(FIXTURE_APP);
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });

  // 1. Machine
  await openDrawer(app);
  await app.press("id:sidebar-machine");
  await app.waitFor("id:machine-metadata", { timeout: 15_000 });
  await app.wait(400);
  await app.screenshot(`artifacts/mobile/${name}/machine.png`);

  // 2. Automations + Detail
  await openDrawer(app);
  await app.press("id:sidebar-automations");
  await app.waitFor("id:automation-row-aut_fx_standup", { timeout: 15_000 });
  await app.wait(400);
  await app.screenshot(`artifacts/mobile/${name}/automations.png`);
  await app.press("id:automation-row-aut_fx_standup");
  await app.waitFor("id:automation-detail-sheet", { timeout: 10_000 });
  await app.wait(500);
  await app.screenshot(`artifacts/mobile/${name}/automations-detail.png`);
  await app.press("id:automation-detail-close");
  await app.waitUntil(() => !app.shows("id:automation-detail-sheet"), { timeout: 10_000 });

  // 3. Usage modal
  await openDrawer(app);
  await app.waitFor("id:sidebar-usage-icon", { timeout: 10_000 });
  await app.press("id:sidebar-usage-icon");
  await app.waitFor("id:usage-modal", { timeout: 10_000 });
  await app.waitFor("id:usage-claude-pool", { timeout: 10_000 });
  await app.wait(500);
  await app.screenshot(`artifacts/mobile/${name}/usage-modal.png`);

  app.dispose();
});

test("Open project and Add project flow rendered on device", async () => {
  const { app, name } = await openEntry(ADD_PROJECT_ENTRY, { "@hoorse:dev/add-project-hosts": "both" });
  await app.waitFor("id:open-project-submit", { timeout: 15_000 });
  await app.wait(400);
  await app.screenshot(`artifacts/mobile/${name}/open-project.png`);

  await app.press("id:open-project-submit");
  await app.waitFor("id:add-project-flow-results", { timeout: 10_000 });
  await app.wait(400);
  await app.screenshot(`artifacts/mobile/${name}/add-project-flow.png`);

  // A wide layout's panel closes on its backdrop; a phone's bottom sheet has none to press and closes on Back.
  if (app.count("id:add-project-flow-backdrop")) await app.press("id:add-project-flow-backdrop", { position: { x: 10, y: 10 } });
  else await app.back();
  await app.waitUntil(() => app.count("id:add-project-flow-results") === 0, { timeout: 10_000 });

  app.dispose();
});
