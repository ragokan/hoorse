// Frames of the Trustme Dashboard on the web target and at phone width: the home page with an approval, a question,
// three notices, two schedules (one paused) and today's run; the whole home page with the agents grid; the Inbox and
// Schedules views and the editor; the empty states. Run on the GUI build host only, with the Playwright headless shell:
//   cd packages/app && nsh test --target web --browser <chrome-headless-shell> src/trustme/dashboard/dev/dashboard.screens.test.tsx
// Frames land in packages/app/artifacts/trustme-dashboard/*.png. A browser that fails to start fails the test.
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SCENARIO_KEY = "@hoorse:dev/trustme-dashboard-scenario";
const DASHBOARD = JSON.stringify({ kind: "dashboard" });

async function start(scenario: string, width: number, height: number): Promise<App> {
  const app = await open(ENTRY, {
    platform: "macos",
    width,
    height,
    storage: { [ROUTE_KEY]: DASHBOARD, [SCENARIO_KEY]: scenario },
    colorScheme: "dark",
  });
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  const ready = scenario === "empty" ? "id:trustme-dashboard-agents-empty" : "id:trustme-dashboard-agent-aurora";
  await app.waitFor(ready, { timeout: 20_000 });
  return app;
}

async function shot(app: App, name: string) {
  await app.wait(450);
  await app.screenshot("artifacts/trustme-dashboard/" + name + ".png");
}

test("web: home page with an approval, a question, three notices, two schedules and today's run", async () => {
  const app = await start("default", 1200, 800);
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

test("web: the whole home page, agents grid included", async () => {
  const app = await start("default", 1200, 1400);
  await app.waitFor("id:trustme-dashboard-agents");
  await shot(app, "08-home-full-web");
  app.dispose();
});

test("web: 390 px phone width, home and Inbox", async () => {
  const app = await start("default", 390, 844);
  await shot(app, "05-home-390");
  await app.press("id:trustme-inbox-open");
  await app.waitFor("id:trustme-inbox");
  await shot(app, "06-inbox-390");
  app.dispose();
});

test("web: the whole home page at 390 px", async () => {
  const app = await start("default", 390, 1500);
  await app.waitFor("id:trustme-dashboard-agents");
  await shot(app, "09-home-full-390");
  app.dispose();
});

test("web: empty states", async () => {
  const app = await start("empty", 1200, 800);
  expect(app.texts()).toContain("No agents yet.");
  await shot(app, "07-empty-web");
  app.dispose();
});

// The Inbox fills the first screen of the fixture; each frame scrolls to the Cards.
test("web: the agents' cards, then with Edit on (desktop and 390 px)", async () => {
  const wide = await start("cards", 1200, 800);
  await wide.waitFor("id:trustme-cards-grid");
  await wide.scroll("id:trustme-dashboard-scroll", 1060);
  await shot(wide, "10-cards-web");
  await wide.press("id:trustme-cards-edit");
  await wide.waitFor("id:trustme-card-controls-aurora-mail");
  await shot(wide, "11-cards-edit-web");
  wide.dispose();
  const phone = await start("cards", 390, 844);
  await phone.waitFor("id:trustme-cards-grid");
  await phone.scroll("id:trustme-dashboard-scroll", 1250);
  await shot(phone, "12-cards-390");
  await phone.press("id:trustme-cards-edit");
  await phone.waitFor("id:trustme-card-controls-aurora-mail");
  await shot(phone, "13-cards-edit-390");
  phone.dispose();
});
