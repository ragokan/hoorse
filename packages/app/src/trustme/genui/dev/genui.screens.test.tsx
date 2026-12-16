// Frames of Trustme's GenUI on the real targets (nothing here runs in headless tests: the probes stand down when the
// target is not theirs). Web (Mac desktop layout, headless Chrome on the GUI build host):
//   mkdir -p artifacts/genui/web && cd packages/app && nsh test --target web --browser <chrome-headless-shell> src/trustme/genui/dev/genui.screens.test.tsx
//   → artifacts/genui/web/*.png
// Android emulator (phone):
//   mkdir -p artifacts/mobile/android && scripts/device-test.sh android src/trustme/genui/dev/genui.screens.test.tsx
//   → artifacts/mobile/android/genui-*.png
import { type App, expect, open, test } from "nsh/test";

const SCENARIO_KEY = "@hoorse:dev/genui-scenario";
type Target = "web" | "android";

async function start(target: Target, scenario: string, selector: string): Promise<App | null> {
  let app: App;
  try {
    const storage = { [SCENARIO_KEY]: scenario };
    app =
      target === "web"
        ? await open("./Entry.tsx", { platform: "macos", width: 1100, height: 900, storage, colorScheme: "dark" })
        : await open("./Entry.tsx", { platform: "android", storage, colorScheme: "dark" });
  } catch {
    return null;
  }
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 20_000 });
  const platform = app.storage()["harness.platform"];
  if ((target === "android" && platform !== "android") || (target === "web" && platform !== "web" && platform !== "macos")) {
    app.dispose();
    return null;
  }
  await app.waitFor(selector, { timeout: 30_000 });
  return app;
}

async function shot(app: App, target: Target, name: string) {
  await app.wait(600);
  await app.screenshot(target === "android" ? `artifacts/mobile/android/genui-${name}.png` : `artifacts/genui/web/${name}.png`);
}

for (const target of ["web", "android"] as const) {
  test(`${target}: every component, scrolled`, async () => {
    const app = await start(target, "all", "id:genui-spec-p_all");
    if (!app) return;
    using _app = app;
    await shot(app, target, "01-all-top");
    for (const [index, offset] of [700, 700, 700, 700].entries()) {
      await app.scroll("id:genui-page", offset);
      await shot(app, target, `01-all-${index + 2}`);
    }
  });

  test(`${target}: charts`, async () => {
    const app = await start(target, "charts", "id:genui-spec-p_charts");
    if (!app) return;
    using _app = app;
    await shot(app, target, "02-charts-top");
    await app.scroll("id:genui-page", 650);
    await shot(app, target, "02-charts-bottom");
  });

  test(`${target}: checklist ticked, a decision won, a refused tick`, async () => {
    const ticked = await start(target, "ticked", "id:genui-spec-p_check");
    if (!ticked) return;
    {
      using _ticked = ticked;
      expect(ticked.accessibility("id:genui-check-milk")?.checked).toBe("true");
      await shot(ticked, target, "03-checklist-ticked");
    }
    const decision = await start(target, "decision", "id:genui-spec-p_decide");
    if (decision) {
      using _decision = decision;
      await decision.press("id:genui-btn-yes");
      await decision.waitFor("id:genui-winner-p_decide");
      await shot(decision, target, "04-decision-chosen");
    }
    const refused = await start(target, "refuse", "id:genui-spec-p_check");
    if (refused) {
      using _refused = refused;
      await refused.press("id:genui-check-milk");
      await refused.waitFor("text:Could not save that tick.", { timeout: 10_000 });
      await shot(refused, target, "05-tick-refused");
    }
  });

  test(`${target}: widgets`, async () => {
    const app = await start(target, "widgets", "id:genui-widget-w_new");
    if (!app) return;
    using _app = app;
    await app.wait(2500);
    await shot(app, target, "06-widgets");
    await app.wait(6000);
    await shot(app, target, "07-widgets-settled");
  });
}
