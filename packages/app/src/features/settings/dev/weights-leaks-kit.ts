// The Font weight sweep's check, shared by weights.leaks.*.test.tsx (several files, so that the sweep runs them at the
// same time, docs/testing.md#ci).
// Every text on the sweep's screens follows the Font weight step: the same screen at 0 and at +100, and each text on it draws a
// heavier weight at +100 unless it is code (a mono face never takes the step). A text that draws the same weight at both is one the
// offset does not reach. Headless: it reads each text's resolved style (`spanStyle`), so it checks what the app asks the platform for.
// (A text input's own text is not a span: the device test composer-weight.device.test.tsx draws the composer's.)
import { type App, expect, open, test } from "nsh/test";
import { ROUTE_KEY, SCREENS, SETTINGS_KEY, type SweepScreen } from "./weights-sweep";

const FIXTURE = "../../../../dev/FixtureApp.tsx";
const LAYOUTS = {
  macos: [1280, 900],
  android: [412, 915],
} as const;
const MONO = /mono|menlo|courier|consolas|code/i;

async function launch(screen: SweepScreen, platform: "macos" | "android", width: number, height: number, offset: number): Promise<App> {
  const app = await open(FIXTURE, {
    platform,
    width,
    height,
    colorScheme: "dark",
    storage: { [ROUTE_KEY]: JSON.stringify(screen.route), [SETTINGS_KEY]: JSON.stringify({ textWeightOffset: offset }) },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 30_000 });
  const drawer = "id:mobile-panel-agent-list";
  if (screen.name !== "drawer" && app.count(drawer) > 0 && app.viewStyle(drawer)?.effectiveOpacity === 1) {
    await app.press("id:sidebar-close");
    // Closed, it is off the screen, where no selector finds it.
    await app.waitUntil(() => (app.viewStyle(drawer)?.effectiveOpacity ?? 0) === 0);
  }
  if (screen.ready) await app.waitFor(screen.ready, { timeout: 15_000 });
  await app.wait(400);
  await screen.then?.(app);
  await app.wait(400);
  return app;
}

/** Each distinct text on screen with the weight it draws (code, a mono face, left out). */
function weights(app: App): Map<string, number> {
  const out = new Map<string, number>();
  for (const text of new Set(app.texts())) {
    if (!text.trim() || /[>\n]/.test(text)) continue;
    try {
      const style = app.spanStyle(`text:${text} >> nth=0`);
      if (style.fontFamily && MONO.test(style.fontFamily)) continue;
      out.set(text, style.fontWeight);
    } catch {
      // Not a span of its own (an input's value, an icon's label).
    }
  }
  return out;
}

/** The test of one platform over every `parts`th screen from `part` (from 0): the parts together are all the screens. */
export function leakTest(platform: keyof typeof LAYOUTS, part: number, parts: number) {
  const [width, height] = LAYOUTS[platform];
  test(`${platform}: every text on the sweep's screens draws heavier at +100 than at 0 (part ${part + 1} of ${parts})`, async () => {
    const stuck: string[] = [];
    for (const [index, screen] of SCREENS.entries()) {
      if (index % parts !== part) continue;
      if (screen.compactOnly && platform === "macos") continue;
      const base = await launch(screen, platform, width, height, 0);
      const at0 = weights(base);
      base.dispose();
      const plus = await launch(screen, platform, width, height, 100);
      const at100 = weights(plus);
      plus.dispose();
      for (const [text, weight] of at0) {
        const heavier = at100.get(text);
        if (heavier !== undefined && heavier <= weight) stuck.push(`${screen.name}: "${text.slice(0, 50)}" ${weight} → ${heavier}`);
      }
      console.log(`${platform} ${screen.name}: ${at0.size} texts, ${stuck.filter((line) => line.startsWith(screen.name + ":")).length} stuck`);
    }
    console.log(`STUCK ${platform}\n${stuck.join("\n")}`);
    expect(stuck).toEqual([]);
  }, 600_000);
}
