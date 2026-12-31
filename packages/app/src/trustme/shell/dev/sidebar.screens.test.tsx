// Frames of the Trustme sidebar (the probes stand down when the target is headless). Web, on the GUI build host:
//   mkdir -p artifacts/trustme-sidebar/web && cd packages/app && nsh test --target web src/trustme/shell/dev/sidebar.screens.test.tsx
//   → artifacts/trustme-sidebar/web/*.png
import { type App, expect, open, test } from "nsh/test";
import { createShot } from "../../../testing/screenshot";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SCENARIO_KEY = "@hoorse:dev/trustme-shell-scenario";

async function start(scenario: string, theme: string, width: number, height: number, route: object): Promise<App | null> {
  let app: App;
  try {
    app = await open(ENTRY, {
      platform: "macos",
      width,
      height,
      colorScheme: "dark",
      storage: { [ROUTE_KEY]: JSON.stringify(route), [SCENARIO_KEY]: scenario, "@hoorse:app-settings": JSON.stringify({ theme }) },
    });
  } catch (error) {
    // Another target's test: open() refuses what this target cannot honor. Any other failure is this test's.
    if ((error as { code?: unknown }).code === "ERR_NSH_TEST_UNSUPPORTED") return null;
    throw error;
  }
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 20_000 });
  if (app.storage()["harness.platform"] !== "web" && app.storage()["harness.platform"] !== "macos") {
    app.dispose();
    return null;
  }
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  return app;
}

const shot = createShot(450, (_app, name: string) => "artifacts/trustme-sidebar/web/" + name + ".png");

const DASHBOARD = { kind: "dashboard" };
// The app has no light theme: the frames use its default (Monokai Pro Darker here; a Trustme build's own Ink) and its lightest dark preset.
const THEMES = [["default", "monokaiDarker"], ["monokai-pro", "monokaiPro"]] as const;

test("sidebar frames: zero, one and 14 agents, dark and light", async () => {
  for (const [scheme, theme] of THEMES) {
    const zero = await start("zero", theme, 1200, 800, DASHBOARD);
    if (!zero) return;
    await zero.waitFor("id:trustme-agents-empty");
    await shot(zero, "desktop-" + scheme + "-zero");
    zero.dispose();
    const one = await start("one", theme, 1200, 800, DASHBOARD);
    await one!.waitFor("id:trustme-agent-row-agent-1");
    await shot(one!, "desktop-" + scheme + "-one");
    one!.dispose();
    const many = await start("many", theme, 1200, 800, DASHBOARD);
    await many!.waitFor("id:trustme-agent-row-agent-1");
    expect(many!.shows("id:trustme-group-needs")).toBe(true);
    await shot(many!, "desktop-" + scheme + "-many");
    await many!.press("id:trustme-agent-row-agent-1");
    await many!.waitUntil(() => many!.accessibility("id:trustme-agent-row-agent-1")?.selected === true);
    await shot(many!, "desktop-" + scheme + "-many-selected");
    many!.dispose();
  }
}, 240_000);

test("sidebar frames: phone width drawer, dark and light", async () => {
  for (const [scheme, theme] of THEMES) {
    const app = await start("many", theme, 390, 844, DASHBOARD);
    if (!app) return;
    await app.waitFor("id:trustme-dashboard");
    await app.press("id:header-menu-button");
    await app.waitFor("id:trustme-agent-row-agent-1");
    await shot(app, "phone-" + scheme + "-drawer");
    app.dispose();
  }
}, 240_000);
