// Font weight sweep on the web target: the screens of weights-sweep.ts on a Mac window and at a phone's width (the web target
// takes desktop platforms only, so the phone frame is a Mac window 390 pt wide), at −100, 0 and +100. A screens test: the sweep skips it.
//   nsh test --target web --browser <chrome-headless-shell> src/features/settings/dev/weights.screens.test.tsx
// Frames go to artifacts/font-weight/<mac|phone>/weights-<screen>-<step>.png.
import { open, test } from "nsh/test";
import { END_STEPS, ROUTE_KEY, SCREENS, SETTINGS_KEY, STEPS, stepName } from "./weights-sweep";

const FIXTURE = "../../../../dev/FixtureApp.tsx";
const LAYOUTS = [
  ["mac", "macos", 1280, 900],
  ["phone", "macos", 390, 844],
] as const;

for (const [layout, platform, width, height] of LAYOUTS) {
  for (const offset of END_STEPS) {
    test(`${layout}: the sweep screens at Font weight ${stepName(offset)}`, async () => {
      for (const screen of SCREENS) {
        if (screen.compactOnly && layout === "mac") continue;
        const app = await open(FIXTURE, {
          platform,
          width,
          height,
          colorScheme: "dark",
          storage: { [ROUTE_KEY]: JSON.stringify(screen.route), [SETTINGS_KEY]: JSON.stringify({ textWeightOffset: offset }) },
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
          await app.screenshot(`artifacts/font-weight/${layout}/weights-${screen.name}-${stepName(offset)}.png`);
        } catch (error) {
          console.log(`SCREEN ${layout} ${screen.name} at ${stepName(offset)} failed: ${String(error).slice(0, 200)}`);
        }
        app.dispose();
      }
    }, 900_000);
  }
}

// Settings › Appearance with the Font weight row (it is below the sizes, so the window is taller than the sweep's) at every step.
for (const [layout, width, height] of [
  ["mac", 1280, 1000],
  ["phone", 390, 1300],
] as const) {
  test(`${layout}: Settings › Appearance with the Font weight row at every step`, async () => {
    for (const offset of STEPS) {
      const app = await open("./Entry.tsx", {
        platform: "macos",
        width,
        height,
        colorScheme: "dark",
        storage: {
          "@hoorse:dev/settings-route": JSON.stringify({ kind: "settings", page: "appearance" }),
          [SETTINGS_KEY]: JSON.stringify({ textWeightOffset: offset }),
        },
      });
      await app.waitFor("id:appearance-weight-row", { timeout: 30_000 });
      await app.wait(500);
      await app.screenshot(`artifacts/font-weight/${layout}/settings-weight-row-${stepName(offset)}.png`);
      app.dispose();
    }
  }, 300_000);
}
