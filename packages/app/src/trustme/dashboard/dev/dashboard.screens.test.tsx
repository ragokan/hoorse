// Frames of the Trustme Dashboard on the web target and at phone width: what waits, the cards, what is coming up and what ran;
// the Schedules view and the editor; the empty states. Run on the GUI build host only, with the Playwright headless shell:
//   cd packages/app && nsh test --target web --browser <chrome-headless-shell> src/trustme/dashboard/dev/dashboard.screens.test.tsx
// Frames land in packages/app/artifacts/trustme-dashboard/*.png. A browser that fails to start fails the test.
import { type App, expect, open, test } from "nsh/test";
import { createShot } from "../../../testing/screenshot";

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
  const ready = scenario === "empty" ? "id:trustme-coming-up-empty" : "id:trustme-waiting-aurora";
  await app.waitFor(ready, { timeout: 20_000 });
  return app;
}

const shot = createShot(450, (_app, name: string) => "artifacts/trustme-dashboard/" + name + ".png");

test("web: home page with an approval, a question, three finished replies and today's run", async () => {
  const app = await start("default", 1200, 800);
  await shot(app, "01-home-web");
  await app.press("id:trustme-sidebar-schedules");
  await app.waitFor("id:trustme-schedules-list");
  await shot(app, "03-schedules-web");
  await app.press("id:trustme-schedules-new");
  await app.waitFor("id:trustme-schedule-editor");
  await shot(app, "04-schedule-editor-web");
  app.dispose();
});

test("web: the whole home page", async () => {
  const app = await start("default", 1200, 1400);
  await app.waitFor("id:trustme-ran-today");
  await shot(app, "08-home-full-web");
  app.dispose();
});

test("web: 390 px phone width", async () => {
  const app = await start("default", 390, 844);
  await shot(app, "05-home-390");
  app.dispose();
});

test("web: the whole home page at 390 px", async () => {
  const app = await start("default", 390, 1500);
  await app.waitFor("id:trustme-ran-today");
  await shot(app, "09-home-full-390");
  app.dispose();
});

test("web: empty states", async () => {
  const app = await start("empty", 1200, 800);
  expect(app.texts()).toContain("No helpers yet. Make one with New helper in the sidebar.");
  await shot(app, "07-empty-web");
  app.dispose();
});

// What waits fills the first screens of the phone; its frames scroll to the cards.
test("web: the agents' cards, then with Edit on (desktop and 390 px)", async () => {
  const wide = await start("cards", 1200, 800);
  await wide.waitFor("id:trustme-cards-grid");
  await shot(wide, "10-cards-web");
  await wide.press("id:trustme-cards-edit");
  await wide.waitFor("id:trustme-card-controls-aurora-mail");
  await shot(wide, "11-cards-edit-web");
  wide.dispose();
  const phone = await start("cards", 390, 844);
  await phone.waitFor("id:trustme-cards-grid");
  await phone.scroll("id:trustme-dashboard-scroll", 2200);
  await shot(phone, "12-cards-390");
  await phone.press("id:trustme-cards-edit");
  await phone.waitFor("id:trustme-card-controls-aurora-mail");
  await shot(phone, "13-cards-edit-390");
  phone.dispose();
});
