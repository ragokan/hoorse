// Frames of the Attention block in a transcript like the Work card mockups' 02-jump, at 1280 x 720:
// untinted (its resting state) and tinted (a jump landed on it, surface2 for 1.2 s). Saved to
// artifacts/h2/, pulled and kept under ~/.local/state/hoorse/work-card/h2/.
//   nsh test --target web src/features/timeline/dev/needs-user.screens.test.tsx
// Headless runs draw nothing: the frames are skipped and the behaviour checks still run.
import { type App, expect, open, test } from "nsh/test";
import { SCREENS_NEED } from "./NeedsUserScreensEntry";

let drawn = true;
const DIR = "artifacts/h2";

async function shot(app: App, name: string) {
  if (!drawn) return;
  await app.wait(300);
  try {
    await app.screenshot(`${DIR}/${name}.png`);
  } catch (error) {
    if (!/real platform|draws nothing|headless/i.test(String(error))) throw error;
    drawn = false;
  }
}

const ROW = "id:needs-user-row";

async function start(): Promise<App> {
  const app = await open("./NeedsUserScreensEntry.tsx", {
    platform: "web",
    width: 1280,
    height: 720,
    colorScheme: "dark",
    // Manual clock: the tint's 1.2 s timer runs only when the test moves it, so the tinted frame is taken while it shows.
    clock: {},
    reducedMotion: false,
  });
  await app.waitFor("id:agent-stream-list");
  await app.waitFor(`id:needs-user-row >> text:${SCREENS_NEED.title}`);
  return app;
}

test("Attention block: resting frame and tinted landing frame at 1280 x 720", async () => {
  using app = await start();
  // The block sits in the 02-jump transcript under its reply text, with the generic edit_work_items row above.
  await app.waitFor("text:Edit work items");
  expect(app.viewStyle(ROW)?.backgroundColor ?? null).toBeNull();
  await shot(app, "needs-user-01-untinted");
  // Expand the two edit calls' tool group so its rows read as in the mockup.
  await app.press("text:Edited 2 files");
  await app.waitFor("text:src/auth/reads/common.ts");
  await app.waitFor("text:src/auth/reads/admin.ts");
  await shot(app, "needs-user-01b-untinted-edits");
  await app.host.send("tint");
  // The jump runs asynchronously (the host command does not wait for it): wait for the tint to land.
  await app.waitUntil(() => (app.viewStyle(ROW)?.backgroundColor ?? null) !== null);
  await shot(app, "needs-user-02-tinted");
  await app.clock!.runFor(1300);
  expect(app.viewStyle(ROW)?.backgroundColor ?? null).toBeNull();
}, 120_000);
