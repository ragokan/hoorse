// The lightbox's zoom on a device: `scripts/device-test.sh android` runs it on the emulator, `scripts/device-test.sh ios`
// on the iPad simulator. The toolbar zooms the image through NSH's scroll view (on Android it scales around the top left
// corner; a pinch is not driven here: the test API takes no touches on a device). Reset returns it to the fit, and zoom in
// is disabled at 8×. Screenshots go to artifacts/mobile/<platform>/.
//   scripts/device-test.sh android src/ui/controls/dev/lightbox-zoom.device.test.tsx
//   scripts/device-test.sh ios src/ui/controls/dev/lightbox-zoom.device.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ZOOM_IN = "label:Zoom in";
const ZOOM_OUT = "label:Zoom out";
const RESET = "label:Reset view";
const CANVAS = "id:attachment-lightbox-canvas";

test("the toolbar zooms the lightbox image to 8× and back to the fit, on the phone or the iPad", async () => {
  // The device fills its screen, so no size: a size is unsupported on either target.
  let app: App;
  let name = "android";
  try {
    app = await open("./LightboxEntry.tsx", { platform: "android" });
  } catch {
    name = "ios";
    app = await open("./LightboxEntry.tsx", { platform: "ios" });
  }
  await app.press("id:open-lightbox");
  await app.waitFor("id:attachment-lightbox-image");
  await app.waitUntil(() => app.viewStyle("id:attachment-lightbox-image")?.effectiveOpacity === 1);
  expect(app.accessibility(RESET)?.disabled).toBe(true);
  await app.press(ZOOM_IN);
  await app.waitUntil(() => app.accessibility(RESET)?.disabled === false);
  await app.wait(400);
  await app.screenshot(`artifacts/mobile/${name}/n18-lightbox-zoomed-once.png`);
  for (let i = 0; i < 12 && !app.accessibility(ZOOM_IN)?.disabled; i++) await app.press(ZOOM_IN);
  await app.waitUntil(() => app.accessibility(ZOOM_IN)?.disabled === true);
  await app.wait(400);
  await app.screenshot(`artifacts/mobile/${name}/n18-lightbox-zoomed-max.png`);
  await app.press(RESET);
  await app.waitUntil(() => app.accessibility(RESET)?.disabled === true);
  await app.wait(400);
  await app.screenshot(`artifacts/mobile/${name}/n18-lightbox-fit.png`);

  // Reset then immediately Zoom in: the newer zoom must survive past the pending reset's settle window.
  await app.press(ZOOM_IN);
  await app.waitUntil(() => app.accessibility(RESET)?.disabled === false);
  await app.press(RESET);
  await app.press(ZOOM_IN);
  await app.wait(500);
  expect(app.accessibility(RESET)?.disabled).toBe(false);
  expect(app.accessibility(ZOOM_IN)?.disabled).toBe(false);

  // Reset settles at the fit and leaves the frame centred.
  await app.press(RESET);
  await app.wait(450);
  expect(app.accessibility(RESET)?.disabled).toBe(true);
  expect(app.accessibility(ZOOM_OUT)?.disabled).toBe(true);
  const canvas = app.layout(CANVAS)!;
  const image = app.layout("id:attachment-lightbox-image")!;
  expect(Math.abs(image.x - (canvas.width - image.width) / 2)).toBeLessThanOrEqual(1);
});

test("a tap on the dark margin closes the lightbox on a device", async () => {
  let app: App;
  try {
    app = await open("./LightboxEntry.tsx", { platform: "android" });
  } catch {
    app = await open("./LightboxEntry.tsx", { platform: "ios" });
  }
  await app.press("id:open-lightbox");
  await app.waitFor("id:attachment-lightbox-image");
  const canvas = app.layout(CANVAS)!;
  // 4 pt from the left edge is outside the fitted image; Scroll reports the tap through onPress (NSH #6107/#6129).
  await app.press(CANVAS, { position: { x: 4, y: canvas.height / 2 } });
  await app.waitUntil(() => !app.shows("id:attachment-lightbox-overlay"));
});
