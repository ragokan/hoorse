// Frames of Trustme's Settings on the web target (headless Chrome, a GUI host): the desktop layout at 1200 x 800 and the
// phone layout at 390 x 844 (the compact stack under 600 pt). Nothing here runs in headless tests.
//   cd packages/app && mkdir -p artifacts/settings-ui && nsh test --target web src/trustme/settings/dev/settings-ui.screens.test.tsx
//   -> artifacts/settings-ui/web/*.png (desktop) and artifacts/settings-ui/phone/*.png (phone width)
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:dev/trustme-settings-route";
const SCENARIO_KEY = "@hoorse:dev/trustme-settings-scenario";
const DESKTOP = { width: 1200, height: 800 };
const PHONE = { width: 390, height: 844 };

async function start(page: string, window: { width: number; height: number }, scenario = "default"): Promise<App | null> {
  const app = await open(ENTRY, {
    platform: "macos",
    width: window.width,
    height: window.height,
    storage: { [ROUTE_KEY]: JSON.stringify({ kind: "settings", page }), [SCENARIO_KEY]: scenario },
    colorScheme: "dark",
  });
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 20_000 });
  if (app.storage()["harness.platform"] !== "web") {
    app.dispose();
    return null;
  }
  return app;
}

async function shot(app: App, folder: "web" | "phone", name: string) {
  await app.wait(450);
  await app.screenshot(`artifacts/settings-ui/${folder}/${name}.png`);
}

test("web, desktop: the Trustme Settings list, Profile, Providers & Google, Archived agents", async () => {
  const app = await start("profile", DESKTOP);
  if (!app) return;
  await app.waitFor("id:profile-page", { timeout: 20_000 });
  expect(app.shows("id:settings-section-hosts")).toBe(true);
  await shot(app, "web", "01-profile");
  await app.press("id:settings-section-providers");
  await app.waitFor("id:providers-page", { timeout: 20_000 });
  await app.waitFor("id:google-section", { timeout: 20_000 });
  await shot(app, "web", "02-providers-google");
  await app.press("id:settings-section-archived");
  await app.waitFor("id:archived-page", { timeout: 20_000 });
  await shot(app, "web", "03-archived-agents");
  app.dispose();
}, 240_000);

test("web, phone width: the Settings list, then Profile, Providers & Google and Archived agents as pages", async () => {
  const app = await start("", PHONE);
  if (!app) return;
  await app.waitFor("id:settings-section-profile", { timeout: 20_000 });
  await shot(app, "phone", "04-list");
  await app.press("id:settings-section-profile");
  await app.waitFor("id:profile-page", { timeout: 20_000 });
  await shot(app, "phone", "05-profile");
  await app.press("id:settings-section-providers");
  await app.waitFor("id:providers-page", { timeout: 20_000 });
  await shot(app, "phone", "06-providers-google");
  app.dispose();
}, 240_000);