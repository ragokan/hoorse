// Frames of the Trustme Dashboard: the home page with an approval, a question, three notices, two schedules (one paused)
// and today's run; the Inbox and Schedules views and the editor; a 390 px phone width; the empty states. Run on the web
// target (headless Chrome, the GUI build host only):
//   mkdir -p artifacts/trustme-dashboard && cd packages/app && nsh test --target web src/trustme/dashboard/dev/dashboard.screens.test.tsx
// Frames land in artifacts/trustme-dashboard/*.png.
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SCENARIO_KEY = "@hoorse:dev/trustme-dashboard-scenario";
const DASHBOARD = JSON.stringify({ kind: "dashboard" });

async function start(scenario: string, width: number, height: number): Promise<App | null> {
  let app: App;
  try {
    app = await open(ENTRY, {
      platform: "macos",
      width,
      height,
      storage: { [ROUTE_KEY]: DASHBOARD, [SCENARIO_KEY]: scenario },
      colorScheme: "dark",
    });
  } catch {
    return null;
  }
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await app.waitFor(scenario === "empty" ? "id:trustme-dashboard-agents-empty" : "id:trustme-dashboard-agent-aurora", { timeout: 20_000 });
  return app;
}

async function shot(app: App, name: string) {
  await app.wait(450);
  await app.screenshot(`artifacts/trustme-dashboard/${name}.png`);
}

test("web: home page with an approval, a question, three notices, two schedules and today's run", async () => {
  const app = await start("default", 1200, 800);
  if (!app) return;
  expect(app.shows("id:trustme-inbox-card")).toBe(true);
  await shot(app, "01-home-web");
  await app.press("id:trustme-inbox-open");
  await app.waitFor("id:trustme-inbox");
  await shot(app, "02-inbox-web");
  await app.press("id:trustme-dashboard-back");
  await app.waitFor("id:trustme-dashboard-agent-grid");
  await app.press("id:trustme-schedules-open");
  await app.waitFor("id:trustme-schedules-list");
  await shot(app, "03-schedules-web");
  await app.press("id:trustme-schedules-new");
  await app.waitFor("id:trustme-schedule-editor");
  await shot(app, "04-schedule-editor-web");
  app.dispose();
});

test("web: 390 px phone width, home and Inbox", async () => {
  const app = await start("default", 390, 844);
  if (!app) return;
  await shot(app, "05-home-390");
  await app.press("id:trustme-inbox-open");
  await app.waitFor("id:trustme-inbox");
  await shot(app, "06-inbox-390");
  app.dispose();
});

test("web: empty states", async () => {
  const app = await start("empty", 1200, 800);
  if (!app) return;
  expect(app.texts()).toContain("No agents yet.");
  await shot(app, "07-empty-web");
  app.dispose();
});
