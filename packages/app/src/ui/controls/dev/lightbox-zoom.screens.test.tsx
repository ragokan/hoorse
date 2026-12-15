// The lightbox's zoom on the Mac, on NSH's Scroll zoom. A headless run does not zoom, so this file runs on the Mac only
// (the headless sweep leaves out *.screens.test.* files):
//   nsh test --target macos src/ui/controls/dev/lightbox-zoom.screens.test.tsx
// The toolbar zooms the image natively until zoom in is disabled at 8×; reset is enabled while zoomed and returns it to
// the fit; a double press on the image resets the zoom too.
import { expect, open, test } from "nsh/test";

const ZOOM_IN = "label:Zoom in";
const RESET = "label:Reset view";
const CANVAS = "id:attachment-lightbox-canvas";

test("the Mac's toolbar zooms the image to 8×, reset returns it to the fit, and a double press resets too", async () => {
  const app = await open("./LightboxEntry.tsx", { platform: "macos", width: 1100, height: 900 });
  await app.press("id:open-lightbox");
  await app.waitFor("id:attachment-lightbox-image");
  await app.hover("id:attachment-lightbox");
  expect(app.accessibility(RESET)?.disabled).toBe(true);
  await app.press(ZOOM_IN);
  await app.waitUntil(() => app.accessibility(RESET)?.disabled === false);
  for (let i = 0; i < 12 && !app.accessibility(ZOOM_IN)?.disabled; i++) {
    await app.hover("id:attachment-lightbox");
    await app.press(ZOOM_IN);
  }
  await app.waitUntil(() => app.accessibility(ZOOM_IN)?.disabled === true);
  await app.press(RESET);
  await app.waitUntil(() => app.accessibility(RESET)?.disabled === true);
  await app.press(ZOOM_IN);
  await app.waitUntil(() => app.accessibility(RESET)?.disabled === false);
  await app.press(CANVAS);
  await app.press(CANVAS);
  await app.waitUntil(() => app.accessibility(RESET)?.disabled === true);
});
