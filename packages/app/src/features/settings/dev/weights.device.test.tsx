// Font weight sweep on a device: the screens of weights-sweep.ts at −100, 0 and +100. A device test: the sweep skips it.
//   scripts/device-test.sh android src/features/settings/dev/weights.device.test.tsx
//   scripts/device-test.sh ios src/features/settings/dev/weights.device.test.tsx
// Frames go to artifacts/mobile/<platform>/weights-<screen>-<step>.png (step m100, 0, p100).
import { open, test } from "nsh/test";
import { END_STEPS, ROUTE_KEY, SCREENS, SETTINGS_KEY, stepName } from "./weights-sweep";

const FIXTURES = "../../../../dev/MobileFixtureApp.tsx";

for (const offset of END_STEPS) {
  test(`weights sweep at ${stepName(offset)}`, async () => {
    for (const screen of SCREENS) {
      const app = await open(FIXTURES, {
        storage: { [ROUTE_KEY]: JSON.stringify(screen.route), [SETTINGS_KEY]: JSON.stringify({ textWeightOffset: offset }) },
        colorScheme: "dark",
      });
      try {
        await app.waitFor("id:launch-cover", { state: "gone", timeout: 30_000 });
        const drawer = "id:mobile-panel-agent-list";
        if (screen.name !== "drawer" && app.count(drawer) > 0 && app.viewStyle(drawer)?.effectiveOpacity === 1) {
          await app.press("id:sidebar-close");
          await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 0);
        }
        if (screen.ready) await app.waitFor(screen.ready, { timeout: 15_000 });
        await app.wait(600);
        await screen.then?.(app);
        await app.wait(600);
        const platform = app.storage()["harness.platform"] ?? "device";
        await app.screenshot(`artifacts/mobile/${platform}/weights-${screen.name}-${stepName(offset)}.png`);
      } catch (error) {
        console.log(`SCREEN ${screen.name} at ${stepName(offset)} failed: ${String(error).slice(0, 200)}`);
      }
      app.dispose();
    }
  }, 900_000);
}
