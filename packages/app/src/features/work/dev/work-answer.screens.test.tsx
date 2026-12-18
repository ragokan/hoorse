// Frames of a Work card row's Answer button and form, on a Mac column and the phone sheet. Headless runs draw nothing.
//   nsh test --target web src/features/work/dev/work-answer.screens.test.tsx
// Saved to artifacts/answer/.
import { type App, open, test } from "nsh/test";

const KEY = "@hoorse:dev/work-card";
const NEED = "id:work-need-needs_user:ses_fx_work_card:need_fx_slug";
let drawn = true;

async function frame(variant: string, width: number, height: number): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width,
    height,
    storage: { [KEY]: JSON.stringify({ session: "card", variant }) },
  });
  await app.waitFor("id:work-card", { timeout: 20_000 });
  await app.waitFor(NEED);
  await app.wait(400);
  return app;
}

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot(`artifacts/answer/${name}.png`);
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

test("Mac column: the row with Answer, and the form", async () => {
  using app = await frame("column", 1280, 720);
  await app.hover(NEED);
  await app.waitFor("id:work-need-answer-need_fx_slug");
  await shot(app, "card-mac-1-row");
  await app.press("id:work-need-answer-need_fx_slug");
  await app.waitFor("id:work-answer-input");
  await app.type("id:work-answer-input", "Done");
  await shot(app, "card-mac-2-answer");
}, 120_000);

test("phone sheet: the row with Answer, and the form", async () => {
  using app = await frame("sheet", 390, 844);
  await shot(app, "card-phone-1-row");
  await app.press("id:work-need-answer-need_fx_slug");
  await app.waitFor("id:work-answer-input");
  await app.type("id:work-answer-input", "Done");
  await shot(app, "card-phone-2-answer");
}, 120_000);
