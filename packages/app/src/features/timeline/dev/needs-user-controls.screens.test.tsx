// Frames of the Attention block's controls over the fixture host, on a Mac window and a phone window: open (Resolve and
// Answer), the Answer form, and the resolved block. Headless runs draw nothing: the frames are skipped.
//   nsh test --target web src/features/timeline/dev/needs-user-controls.screens.test.tsx
// Saved to artifacts/answer/.
import { type App, open, test } from "nsh/test";
import { SCREENS_NEED } from "./NeedsUserScreensEntry";

let drawn = true;

async function shot(app: App, name: string) {
  if (!drawn) return;
  await app.wait(300);
  try {
    await app.screenshot(`artifacts/answer/${name}.png`);
  } catch (error) {
    if (!/real platform|draws nothing|headless/i.test(String(error))) throw error;
    drawn = false;
  }
}

async function start(width: number, height: number): Promise<App> {
  const app = await open("./NeedsUserScreensEntry.tsx", { platform: "web", width, height, colorScheme: "dark", reducedMotion: true });
  await app.waitFor("id:agent-stream-list");
  await app.waitFor(`id:needs-user-row >> text:${SCREENS_NEED.title}`);
  await app.waitFor("id:needs-user-resolve");
  return app;
}

for (const [name, width, height] of [["mac", 1280, 720], ["phone", 390, 844]] as const) {
  test(`block: open, Answer form and answered at ${name}`, async () => {
    using app = await start(width, height);
    await shot(app, `block-${name}-1-open`);
    await app.press("id:needs-user-answer");
    await app.waitFor("id:needs-user-answer-form-input");
    await app.type("id:needs-user-answer-form-input", "Done");
    await shot(app, `block-${name}-2-answer`);
    await app.press("id:needs-user-answer-form-submit");
    await app.waitFor("id:needs-user-resolved");
    await shot(app, `block-${name}-3-answered`);
  }, 120_000);

  test(`block: resolved by you at ${name}`, async () => {
    using app = await start(width, height);
    await app.press("id:needs-user-resolve");
    await app.waitFor("id:needs-user-resolved");
    await shot(app, `block-${name}-4-resolved`);
  }, 120_000);
}
