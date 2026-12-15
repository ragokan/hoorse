// Mac frames of the pending-input cards (15-question tabs, choices, shell approval) at 1280 on Monokai Pro:
//   nsh test --target macos src/features/session/dev/cards.screens.test.tsx
// Saved to artifacts/cards-b12/. Headless runs draw nothing: there it only walks the cards.
import { type App, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

const ROUTE_KEY = "@hoorse:dev/session-route";
const FIXTURE_KEY = "@hoorse:dev/session-fixture";
const APP_SETTINGS_KEY = "@hoorse:app-settings";

async function start(sessionId: string, fixture: object = {}): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width: 1280,
    height: 900,
    storage: {
      [ROUTE_KEY]: sessionId,
      [FIXTURE_KEY]: JSON.stringify(fixture),
      [APP_SETTINGS_KEY]: JSON.stringify({ theme: "monokaiPro" }),
    },
    colorScheme: "dark",
  });
  await app.waitFor("id:session-header", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]));
  return app;
}

async function shot(app: App, name: string) {
  await app.wait(500);
  try {
    await app.screenshot("artifacts/cards-b12/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
  }
}

test("cards: fifteen questions", async () => {
  using app = await start(fixtureIds.needsAnswer, { manyQuestions: 15 });
  await app.waitFor("id:question-form-question-nav-15");
  await shot(app, "mac-01-15q");
}, 120_000);

test("cards: question choices", async () => {
  using app = await start(fixtureIds.needsAnswer);
  await app.waitFor("id:question-form-card");
  await shot(app, "mac-02-choices");
}, 120_000);

test("cards: shell approval", async () => {
  using app = await start(fixtureIds.needsPermission);
  await app.waitFor("id:permission-request-card");
  await shot(app, "mac-03-permission");
}, 120_000);
