// Frames of Trustme's GenUI on the real targets (nothing here runs in headless tests: the probes stand down when the
// target is not theirs). Web (Mac desktop layout, headless Chrome on the GUI build host), and a phone width of the same
// page (390 x 844 pt, the compact layout):
//   mkdir -p artifacts/genui/web artifacts/genui/phone && cd packages/app && nsh test --target web --browser <chrome-headless-shell> src/trustme/genui/dev/genui.screens.test.tsx
//   → artifacts/genui/web/*.png, artifacts/genui/phone/*.png
//   with `bun trustme/daemon/genui/dev-frame-server.ts` started first: in a browser the widget frames load from it (the
//   dev server has no /genui/frame)
// Android emulator (phone):
//   mkdir -p artifacts/mobile/android && scripts/device-test.sh android src/trustme/genui/dev/genui.screens.test.tsx
//   → artifacts/mobile/android/genui-*.png
import { type App, expect, open, test } from "nsh/test";

const SCENARIO_KEY = "@hoorse:dev/genui-scenario";
const DRAFT_KEY = "@hoorse:dev/genui-draft";
const FRAME_URL_KEY = "@hoorse:dev/genui-frame-url";
// trustme/daemon/genui/dev-frame-server.ts's address.
const FRAME_URL = "http://127.0.0.1:47390/genui/frame";
// The web frames are the Mac window; the phone frames are the same page at a phone's width.
const SIZE = { web: { width: 1100, height: 900 }, phone: { width: 390, height: 844 } } as const;
type Target = "web" | "phone" | "android";

async function start(target: Target, scenario: string, selector: string): Promise<App | null> {
  let app: App;
  try {
    const storage = { [SCENARIO_KEY]: scenario, [FRAME_URL_KEY]: FRAME_URL };
    app =
      target === "android"
        ? await open("./Entry.tsx", { platform: "android", storage, colorScheme: "dark" })
        : await open("./Entry.tsx", { platform: "macos", ...SIZE[target], storage, colorScheme: "dark" });
  } catch (error) {
    // Another target's test: open() refuses what this target cannot honor. Any other failure is this test's.
    if ((error as { code?: unknown }).code === "ERR_NSH_TEST_UNSUPPORTED") return null;
    throw error;
  }
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 20_000 });
  const platform = app.storage()["harness.platform"];
  const onTarget = target === "android" ? platform === "android" : platform === "web" || platform === "macos";
  if (!onTarget) {
    app.dispose();
    return null;
  }
  await app.waitFor(selector, { timeout: 30_000 });
  return app;
}

async function shot(app: App, target: Target, name: string) {
  await app.wait(600);
  const file = target === "android" ? `mobile/android/genui-${name}.png` : `genui/${target}/${name}.png`;
  await app.screenshot(`artifacts/${file}`);
}

for (const target of ["web", "phone", "android"] as const) {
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
}

for (const target of ["web", "phone"] as const) {
  test(`${target}: Mermaid flowcharts, and a diagram that stays source`, async () => {
    const app = await start(target, "flow", "id:genui-spec-p_flow");
    if (!app) return;
    using _app = app;
    await shot(app, target, "flow-1");
    await app.scroll("id:genui-page", 600);
    await shot(app, target, "flow-2");
  });

  test(`${target}: every icon`, async () => {
    const app = await start(target, "icons", "id:genui-spec-p_icons");
    if (!app) return;
    using _app = app;
    await shot(app, target, "icons");
  });
}

test("web: a bar chart's bubble under the pointer", async () => {
  const app = await start("web", "tip", "id:genui-chart-marks-bar");
  if (!app) return;
  using _app = app;
  await app.hover("id:genui-chart-marks-bar");
  await shot(app, "web", "chart-bubble");
});

for (const target of ["web", "android"] as const) {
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

  test(`${target}: a widget's height, prompt and link reach the app`, async () => {
    const app = await start(target, "bridge", "id:genui-widget-w_bridge");
    if (!app) return;
    using _app = app;
    await app.waitUntil(() => {
      const page = app.layout("id:genui-widget-page-w_bridge");
      return page !== null && page !== undefined && page.height > 0 && page.height < 150;
    }, { timeout: 10_000 });
    await app.waitUntil(() => app.storage()[DRAFT_KEY] === "Split it three ways", { timeout: 10_000 });
    await app.waitFor("id:confirm-dialog", { timeout: 10_000 });
    await shot(app, target, "08-widget-bridge");
    await app.press("id:confirm-dialog-cancel");
    await app.waitFor("id:confirm-dialog", { state: "gone" });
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
