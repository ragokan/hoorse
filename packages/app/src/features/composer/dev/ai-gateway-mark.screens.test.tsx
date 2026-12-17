// Frames for the AI Gateway's mark (provider `aigateway`) in the composer's model picker: the desktop rail and row, and the
// phone's model page, in the app's dark appearance (the only one: nsh.json pins dark), with the "ai-gateway" catalog (Entry.tsx). These open a window
// (macos) or run in headless Chrome (web), so they run on the GUI build host (packages/app/AGENTS.md, Commands):
//   nsh test --target macos src/features/composer/dev/ai-gateway-mark.screens.test.tsx   desktop frames, in a window
//   nsh test --target web src/features/composer/dev/ai-gateway-mark.screens.test.tsx     phone frames, 390 x 844, headless
// Frames land in artifacts/ai-gateway-mark/ as desktop-dark.png and phone-dark[-search].png.
import { type App, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const STORAGE = { "@hoorse:dev/composer-catalog": "ai-gateway" };
const ROW = "id:model-row-aigateway-deepseek-v4.1-flash";
const DRAWER = "id:mobile-panel-agent-list";
const DIR = "artifacts/ai-gateway-mark";
const SCHEMES = ["dark"] as const;

async function shot(app: App, name: string) {
  await app.wait(450);
  await app.screenshot(`${DIR}/${name}.png`);
}

async function closeDrawer(app: App) {
  if (app.count(DRAWER) === 0 || app.count("id:sidebar-close") === 0 || (app.viewStyle(DRAWER)?.effectiveOpacity ?? 0) <= 0.5) return;
  await app.press("id:sidebar-close");
  await app.waitUntil(() => (app.viewStyle(DRAWER)?.effectiveOpacity ?? 0) === 0);
}

for (const colorScheme of SCHEMES) {
  test(`desktop ${colorScheme}: the AI Gateway rail and row at 1200 x 800`, async () => {
    using app = await open(ENTRY, { platform: "macos" as const, width: 1200, height: 800, colorScheme, storage: STORAGE });
    await app.waitFor("id:combined-model-selector");
    await app.press("id:combined-model-selector");
    await app.waitFor("id:model-picker");
    await app.waitFor("id:model-picker-rail-provider-aigateway");
    await app.press("id:model-picker-rail-provider-aigateway");
    await app.waitFor(ROW);
    await shot(app, `desktop-${colorScheme}`);
  }, 240_000);

  test(`phone ${colorScheme}: the AI Gateway in the model page at 390 x 844`, async () => {
    // The web target takes a desktop platform only; a 390 pt viewport is the phone layout (isCompact is width-based).
    using app = await open(ENTRY, { platform: "macos" as const, width: 390, height: 844, colorScheme, storage: STORAGE });
    await app.waitFor("id:combined-model-selector", { timeout: 20_000 });
    if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
    await closeDrawer(app);
    await app.press("id:combined-model-selector");
    const opened = () => app.shows("id:agent-controls-model-sheet") || app.shows("id:model-picker");
    try {
      await app.waitUntil(opened, { timeout: 3000 });
    } catch {
      await app.press("id:combined-model-selector");
      await app.waitUntil(opened);
    }
    if (app.shows("id:agent-controls-model-sheet")) {
      await app.press("id:agent-controls-model");
      await app.waitFor("id:phone-model-page");
      await shot(app, `phone-${colorScheme}`);
      await app.type("id:model-search-input", "deepseek");
      await app.waitFor("id:phone-model-search-results");
    } else {
      await app.waitFor("id:model-picker-rail-provider-aigateway");
      await app.press("id:model-picker-rail-provider-aigateway");
    }
    await app.waitFor(ROW);
    await shot(app, `phone-${colorScheme}-search`);
  }, 240_000);
}
