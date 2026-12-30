// The composer draws the Font weight step: its placeholder and its typed text, at −50, 0 and +50, opened at the step and
// after the step changes under an open composer (Settings › Appearance, then back). A device test: the sweep skips it.
//   scripts/device-test.sh android src/features/composer/dev/composer-weight.device.test.tsx
//   scripts/device-test.sh ios src/features/composer/dev/composer-weight.device.test.tsx
// Frames go to artifacts/mobile/<platform>/composer-weight-*.png; each logs the input's layout, so a frame crops to it.
import { type App, expect, open, test } from "nsh/test";

const FIXTURES = "../../../../dev/MobileFixtureApp.tsx";
const ROUTE = "@hoorse:app/last-route";
const SETTINGS = "@hoorse:app-settings";
const SAMPLE = "Weight of the typed composer text, 0123456789 mmmm";
const INPUT = "id:message-input";
const STEPS = [-50, 0, 50] as const;

const label = (offset: number) => (offset > 0 ? `p${offset}` : offset < 0 ? `m${-offset}` : "0");
const stepId = (offset: number) => (offset === 0 ? "appearance-weight-zero" : `appearance-weight-${offset < 0 ? "minus" : "plus"}${Math.abs(offset)}`);

async function launch(offset: number | null): Promise<{ app: App; platform: string }> {
  const storage: Record<string, string> = { [ROUTE]: JSON.stringify({ kind: "new", hostId: "local" }) };
  if (offset !== null) storage[SETTINGS] = JSON.stringify({ textWeightOffset: offset });
  const app = await open(FIXTURES, { storage, colorScheme: "dark" });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 30000 });
  const drawer = "id:mobile-panel-agent-list";
  if (app.count(drawer) > 0) {
    // A compact cold launch opens the drawer over the composer.
    await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 1);
    await app.press("id:sidebar-close");
    await app.waitUntil(() => (app.viewStyle(drawer)?.effectiveOpacity ?? 0) === 0);
  }
  await app.waitFor(INPUT);
  await app.wait(450);
  return { app, platform: app.storage()["harness.platform"] ?? "device" };
}

async function shot(app: App, platform: string, name: string): Promise<void> {
  console.log(`${name} input ${JSON.stringify(app.layout(INPUT))}`);
  await app.screenshot(`artifacts/mobile/${platform}/composer-weight-${name}.png`);
}

for (const offset of STEPS) {
  test(`the composer at Font weight ${label(offset)}: placeholder, then typed text`, async () => {
    const { app, platform } = await launch(offset);
    await shot(app, platform, `${label(offset)}-placeholder`);
    await app.type(INPUT, SAMPLE);
    expect(app.value(INPUT)).toBe(SAMPLE);
    await app.wait(300);
    await shot(app, platform, `${label(offset)}-typed`);
    app.dispose();
  }, 120_000);
}

test("the composer after Font weight changes under it: 0, then +50, then −50", async () => {
  const { app, platform } = await launch(0);
  await app.type(INPUT, SAMPLE);
  await app.wait(300);
  await shot(app, platform, "live-0-typed");
  for (const offset of [50, -50] as const) {
    await app.press("id:header-menu-button");
    await app.waitFor("id:sidebar-settings");
    await app.press("id:sidebar-settings");
    await app.waitFor("id:settings-section-appearance");
    await app.press("id:settings-section-appearance");
    await app.waitFor(`id:${stepId(offset)}`);
    await app.press(`id:${stepId(offset)}`);
    await app.wait(400);
    // The compact settings stack: the page, the list, then the composer's screen.
    for (let i = 0; i < 4 && !app.shows(INPUT); i++) {
      await app.back();
      await app.wait(300);
    }
    await app.waitFor(INPUT);
    await app.wait(600);
    expect(app.value(INPUT)).toBe(SAMPLE);
    await shot(app, platform, `live-${label(offset)}-typed`);
  }
  app.dispose();
}, 240_000);
