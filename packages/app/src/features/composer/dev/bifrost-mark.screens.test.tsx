// Frames for Bifrost's model row in the composer's model picker, at desktop and phone width, with the
// "bifrost" catalog (Entry.tsx). Each target runs its own test and stands down on the other. These open a window
// or a device, so they run on the GUI build host (packages/app/AGENTS.md, Commands); the frames land under artifacts/:
//   nsh test --target macos src/features/composer/dev/bifrost-mark.screens.test.tsx   -> artifacts/bifrost-mark/
//   scripts/device-test.sh android src/features/composer/dev/bifrost-mark.screens.test.tsx -> artifacts/mobile/android/
import { type App, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const STORAGE = { "@hoorse:dev/composer-catalog": "bifrost" };
const ROW = "id:model-row-bifrost-deepseek-v4.1-flash";
const DRAWER = "id:mobile-panel-agent-list";

async function shot(app: App, directory: string, name: string) {
  await app.wait(450);
  await app.screenshot(`${directory}/${name}.png`);
}

async function closeDrawer(app: App) {
  if (app.count(DRAWER) === 0 || (app.viewStyle(DRAWER)?.effectiveOpacity ?? 0) <= 0.5) return;
  await app.press("id:sidebar-close");
  await app.waitUntil(() => (app.viewStyle(DRAWER)?.effectiveOpacity ?? 0) === 0);
}

test("mac: the Bifrost rail and row at desktop width", async () => {
  const desktop = { platform: "macos" as const, width: 1200, height: 800 };
  try {
    (await open(ENTRY, { ...desktop, storage: STORAGE })).dispose();
  } catch {
    return;
  }
  using app = await open(ENTRY, { ...desktop, colorScheme: "dark", storage: STORAGE });
  await app.waitFor("id:combined-model-selector");
  await app.press("id:combined-model-selector");
  await app.waitFor("id:model-picker");
  await app.waitFor("id:model-picker-rail-provider-bifrost");
  await app.press("id:model-picker-rail-provider-bifrost");
  await app.waitFor(ROW);
  await shot(app, "artifacts/bifrost-mark", "desktop-picker");
}, 240_000);

test("android: the Bifrost model in the phone's model sheet", async () => {
  try {
    (await open(ENTRY, { platform: "android" as const, storage: STORAGE })).dispose();
  } catch {
    return;
  }
  // The script supplies the phone's viewport (device-test.sh).
  using app = await open(ENTRY, { platform: "android" as const, colorScheme: "dark", storage: STORAGE });
  await app.waitFor("id:combined-model-selector", { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await closeDrawer(app);
  await app.press("id:combined-model-selector");
  await app.waitUntil(() => app.shows("id:agent-controls-model-sheet") || app.shows("id:model-picker"));
  if (app.shows("id:agent-controls-model-sheet")) {
    await app.press("id:agent-controls-model");
    await app.waitFor("id:phone-model-page");
    await app.type("id:model-search-input", "deepseek");
    await app.waitFor("id:phone-model-search-results");
  } else {
    await app.waitFor("id:model-picker-rail-provider-bifrost");
    await app.press("id:model-picker-rail-provider-bifrost");
  }
  await app.waitFor(ROW);
  await shot(app, "artifacts/mobile/android", "phone-search");
}, 240_000);
