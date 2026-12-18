// Frames of the GenUI gallery for review: a phone (390 x 844) and a desktop window (1200 x 800). The app has only its
// dark appearance for now (nsh.json pins it), so the frames are dark.
//   mkdir -p artifacts/parity-2 && cd packages/app && nsh test --target web --browser <chrome-headless-shell> src/trustme/genui/dev/parity.screens.test.tsx
//   → artifacts/parity-2/<set>-<size>-<name>.png
// Like genui.screens.test.tsx, nothing here runs in the headless sweep: open() refuses what the target cannot honor.
import { type App, open, test } from "nsh/test";

const SCENARIO_KEY = "@hoorse:dev/genui-scenario";
const SET = "after";
const SIZES = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1200, height: 800 },
} as const;

async function start(size: keyof typeof SIZES, scenario: string, selector: string): Promise<App | null> {
  let app: App;
  try {
    app = await open("./Entry.tsx", { platform: "macos", ...SIZES[size], storage: { [SCENARIO_KEY]: scenario }, colorScheme: "dark" });
  } catch (error) {
    if ((error as { code?: unknown }).code === "ERR_NSH_TEST_UNSUPPORTED") return null;
    throw error;
  }
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 20_000 });
  if (!["web", "macos"].includes(app.storage()["harness.platform"] ?? "")) {
    app.dispose();
    return null;
  }
  await app.waitFor(selector, { timeout: 30_000 });
  return app;
}

const shot = async (app: App, size: string, name: string) => {
  await app.wait(700);
  await app.screenshot(`artifacts/parity-2/${SET}-${size}-${name}.png`);
};

for (const size of ["phone", "desktop"] as const) {
  test(`${size}: every component, scrolled`, async () => {
    const app = await start(size, "all", "id:genui-spec-p_all");
    if (!app) return;
    using _app = app;
    await shot(app, size, "all-1");
    for (let step = 2; step <= 5; step += 1) {
      await app.scroll("id:genui-page", size === "phone" ? 700 : 600);
      await shot(app, size, `all-${step}`);
    }
  });

  test(`${size}: charts, scrolled`, async () => {
    const app = await start(size, "charts", "id:genui-spec-p_charts");
    if (!app) return;
    using _app = app;
    await shot(app, size, "charts-1");
    for (let step = 2; step <= 4; step += 1) {
      await app.scroll("id:genui-page", size === "phone" ? 650 : 560);
      await shot(app, size, `charts-${step}`);
    }
  });

  test(`${size}: Mermaid flowcharts, and a diagram that stays source`, async () => {
    const app = await start(size, "flow", "id:genui-spec-p_flow");
    if (!app) return;
    using _app = app;
    await shot(app, size, "flow-1");
    await app.scroll("id:genui-page", size === "phone" ? 600 : 520);
    await shot(app, size, "flow-2");
  });

  test(`${size}: every icon`, async () => {
    const app = await start(size, "icons", "id:genui-spec-p_icons");
    if (!app) return;
    using _app = app;
    await shot(app, size, "icons");
  });

  test(`${size}: a bar chart's bubble under the pointer`, async () => {
    if (size !== "desktop") return;
    const app = await start(size, "tip", "id:genui-chart-marks-bar");
    if (!app) return;
    using _app = app;
    await app.hover("id:genui-chart-marks-bar");
    await shot(app, size, "chart-bubble");
  });
}
