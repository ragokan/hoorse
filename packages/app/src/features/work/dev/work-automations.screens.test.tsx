// Screens of the Work card's scheduled things over the fixture host, drawn headless in Chrome:
//   nsh test --target web src/features/work/dev/work-automations.screens.test.tsx
// Saved to artifacts/work-automations/. The frames name no section, so the same file draws a build with and one without it.
import { type App, open, test } from "nsh/test";

const KEY = "@hoorse:dev/work-card";
let drawn = true;

/** `card`: whether the session has a card to wait for (a session with only a wake-up has none before the card lists it). */
async function frame(session: string, variant: string, width: number, height: number, card = true, sidebar = false): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width,
    height,
    storage: { [KEY]: JSON.stringify({ session, variant, sidebar }) },
  });
  await app.waitFor(card ? "id:work-card" : "id:work-dev-page", { timeout: 20_000 });
  await app.wait(card ? 600 : 1500);
  return app;
}

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/work-automations/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

test("01 column at 1440: two scheduled things, one active and one paused", async () => {
  using app = await frame("automations", "column", 1440, 900);
  await shot(app, "01-column-1440-pair");
});

test("02 phone sheet at 390: two scheduled things", async () => {
  using app = await frame("automations", "sheet", 390, 844);
  await shot(app, "02-sheet-390-pair");
});

test("03 column at 1440: no scheduled things", async () => {
  using app = await frame("card", "column", 1440, 900);
  await shot(app, "03-column-1440-none");
});

test("04 phone sheet at 390: no scheduled things", async () => {
  using app = await frame("card", "sheet", 390, 844);
  await shot(app, "04-sheet-390-none");
});

test("05 column at 1440: every kind the card lists", async () => {
  using app = await frame("automations-all", "column", 1440, 900);
  await shot(app, "05-column-1440-all");
});

test("06 popover and tab: every kind", async () => {
  using popover = await frame("automations-all", "popover", 1200, 900);
  await shot(popover, "06-popover-all");
  using tab = await frame("automations-all", "tab", 1280, 900);
  await shot(tab, "06-tab-all");
});

test("07 phone sheet at 390: every kind", async () => {
  using app = await frame("automations-all", "sheet", 390, 844);
  await shot(app, "07-sheet-390-all");
});

test("08 a session with nothing but a wake-up: column and sheet", async () => {
  using column = await frame("timer", "column", 1440, 900, false);
  await shot(column, "08-timer-column");
  using sheet = await frame("timer", "sheet", 390, 844, false);
  await shot(sheet, "08-timer-sheet");
});
