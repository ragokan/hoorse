// The composer's track panels on a phone: each sheet covers the whole window and its buttons work. NSH's Sheet root
// takes the place it would have in its parent's flow, so a sheet mounted in the pill rail's horizontal Scroll was drawn
// in the Scroll's coordinates (263.6 dp right on the first nightly to do it, 192 dp on the next) with `app.layout`
// still saying x 0. So these read the drawn pixels (sheet-pixels.ts) as well as the layout: on a row above the sheet,
// the backdrop must dim from x 0 to the window's width.
//   scripts/device-test.sh android src/features/composer/dev/track-panel.device.test.tsx
// at 384 dp (wm size 1080x2340, wm density 450: a test phone) and at the emulator's own 411 dp.
import { expect, open, test } from "nsh/test";
import { backdropSpan } from "./sheet-pixels";

const ENTRY = "./Entry.tsx";
const SHOT = "artifacts/mobile/android/track-panel-";
/** Below the status bar and above the sheets' tops. */
const ROW_DP = 40;

test("android: the background work panel fills the window and its Stop button works", async () => {
  using app = await open(ENTRY, {
    storage: {
      "@hoorse:dev/composer-route": "session:ses_fx_idle",
      "@hoorse:dev/composer-shells": JSON.stringify([{ sessionID: "ses_fx_idle", title: "bun run dev" }]),
    },
  });
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.waitFor("id:background-work-pill");
  const width = Math.round(app.layout("id:dev-session-screen")!.width);
  const before = await app.screenshot(`${SHOT}panel-${width}-before.png`);
  await app.press("id:background-work-pill");
  await app.waitFor("text:bun run dev");
  await app.wait(800);
  const screen = app.layout("id:dev-session-screen")!;
  const panel = app.layout("id:background-work-panel")!;
  console.log("PROBE panel " + JSON.stringify(panel) + " screen " + JSON.stringify(screen));
  expect(panel.x).toBe(0);
  expect(panel.width).toBe(screen.width);
  const after = await app.screenshot(`${SHOT}panel-${width}.png`);
  expect(backdropSpan(before, after, ROW_DP, width)).toEqual({ left: 0, right: width });
  await app.waitFor("label:Stop bun run dev");
  await app.press("label:Stop bun run dev");
  await app.waitFor("text:Dismiss");
  await app.press("text:Dismiss");
  await app.waitFor("id:background-work-pill", { state: "gone" });
  await app.waitFor("id:background-work-panel", { state: "gone" });
}, 150_000);

test("android: a Code Mode script's sheet, opened from the background work panel, covers the window", async () => {
  using app = await open(ENTRY, {
    storage: {
      "@hoorse:dev/composer-route": "session:ses_fx_idle",
      "@hoorse:dev/composer-script-job": JSON.stringify({ sessionID: "ses_fx_idle" }),
    },
  });
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.waitFor("id:background-work-pill");
  const width = Math.round(app.layout("id:dev-session-screen")!.width);
  const before = await app.screenshot(`${SHOT}script-${width}-before.png`);
  await app.press("id:background-work-pill");
  await app.waitFor("id:background-work-open-cm_fx_script");
  await app.press("id:background-work-open-cm_fx_script");
  await app.waitFor("id:script-job-dialog");
  await app.wait(900);
  const after = await app.screenshot(`${SHOT}script-${width}.png`);
  expect(backdropSpan(before, after, ROW_DP, width)).toEqual({ left: 0, right: width });
  await app.back();
  await app.waitFor("id:script-job-dialog", { state: "gone" });
}, 150_000);
