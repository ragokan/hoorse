// Screens of the Work card over the fixture host, drawn headless in Chrome:
//   nsh test --target web src/features/work/dev/work-card.screens.test.tsx
// Saved to artifacts/work-card/.
import { type App, open, test } from "nsh/test";

const KEY = "@hoorse:dev/work-card";
let drawn = true;

async function frame(session: string, variant: string, width: number, height: number, sidebar = false): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width,
    height,
    storage: { [KEY]: JSON.stringify({ session, variant, sidebar }) },
  });
  await app.waitFor("id:work-card", { timeout: 20_000 });
  await app.wait(400);
  return app;
}

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/work-card/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

test("01 column at 1280 x 720", async () => {
  using app = await frame("card", "column", 1280, 720);
  await app.hover("id:work-need-needs_user:ses_fx_work_card:need_fx_slug");
  await shot(app, "01-column");
});

test("01b column with three needs (a pending permission)", async () => {
  using app = await frame("card-3", "column", 1280, 720);
  await shot(app, "01b-column-three-needs");
});

test("03 unfolded link #680", async () => {
  using app = await frame("card", "column", 1280, 720);
  await app.press("id:work-link-rendair/rendair#680");
  await app.waitFor("id:work-link-details-rendair/rendair#680");
  await shot(app, "03-link-details");
});

test("04 work tree repository", async () => {
  using app = await frame("tree", "column", 1280, 720);
  await shot(app, "04-repository");
  using withPr = await frame("tree-pr", "column", 1280, 720);
  await shot(withPr, "04b-repository-pr");
});

test("05 popover at 1200", async () => {
  using app = await frame("card", "popover", 1200, 720);
  await shot(app, "05-popover");
});

test("05b popover at 1200 with the sidebar open", async () => {
  using app = await frame("card", "popover", 1200, 720, true);
  await shot(app, "05b-popover-sidebar-open");
});

test("06 tab variant (380 pt panel)", async () => {
  using app = await frame("card", "tab", 1280, 720);
  await shot(app, "06-tab");
});

test("07 phone sheet 390 x 844", async () => {
  using app = await frame("card", "sheet", 390, 844);
  await shot(app, "07-sheet");
});

test("08 gh footer (signed out)", async () => {
  using app = await frame("gh-footer", "column", 1280, 720);
  await app.waitFor("id:work-gh-note");
  await shot(app, "08-gh-footer");
});
