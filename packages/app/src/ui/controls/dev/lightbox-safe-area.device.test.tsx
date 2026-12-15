// The chat image viewer on the Android phone: its toolbar controls sit below the status bar, and Close closes it.
// Run on the emulator at 384 dp:
//   scripts/device-test.sh android src/ui/controls/dev/lightbox-safe-area.device.test.tsx
// Screenshot: artifacts/mobile/android/lightbox-safe-area.png (the image viewer with its toolbar below the status bar).
import { expect, open, test } from "nsh/test";

test("android phone: a chat image's viewer closes from its safe-area toolbar", async () => {
  const app = await open("../../../features/session/dev/Entry.tsx", {
    platform: "android",
    storage: { "@hoorse:dev/session-route": "ses_tl_media" },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  await app.waitFor("label:Open release.png", { timeout: 10_000 });
  await app.press("label:Open release.png");
  await app.waitFor("id:attachment-lightbox-image", { timeout: 10_000 });
  await app.waitUntil(() => app.viewStyle("id:attachment-lightbox-image")?.effectiveOpacity === 1);
  // Let the open and fit animations settle before the screenshot.
  await app.wait(1000);
  // The fitted image's centre sits at the viewport's centre horizontally (±1 px).
  const canvas = app.layout("id:attachment-lightbox-canvas")!;
  const image = app.layout("id:attachment-lightbox-image")!;
  expect(Math.abs(image.x + image.width / 2 - (canvas.x + canvas.width / 2))).toBeLessThanOrEqual(1);
  // The toolbar's Close is below the status bar (the screenshot shows the gap) and presses through to the viewer.
  expect(app.shows("id:attachment-lightbox-close")).toBe(true);
  await app.screenshot("artifacts/mobile/android/lightbox-safe-area.png");
  await app.press("id:attachment-lightbox-close");
  await app.waitUntil(() => !app.shows("id:attachment-lightbox-overlay"));
});

const OVERLAY = "id:attachment-lightbox-overlay";
const CANVAS = "id:attachment-lightbox-canvas";

async function openLightbox() {
  const app = await open("./LightboxEntry.tsx", { platform: "android" });
  await app.press("id:open-lightbox");
  await app.waitFor("id:attachment-lightbox-image");
  await app.waitUntil(() => app.viewStyle("id:attachment-lightbox-image")?.effectiveOpacity === 1);
  await app.wait(900);
  return app;
}

test("android phone: a tap on the dark margin beside the fitted image closes the viewer", async () => {
  const app = await openLightbox();
  // At the fit the 352 x 264 image is centred at (192, 430): a press on it keeps the viewer open.
  await app.press(CANVAS, { position: { x: 192, y: 430 } });
  await app.wait(300);
  expect(app.shows(OVERLAY)).toBe(true);
  // The left margin (4, 400) is outside the image; the tap closes the viewer.
  await app.press(CANVAS, { position: { x: 4, y: 400 } });
  await app.waitUntil(() => !app.shows(OVERLAY), { timeout: 5000 });
  app.dispose();
}, 120_000);

test("android phone: a tap on the margin of a zoomed image closes the viewer", async () => {
  const app = await openLightbox();
  await app.press("label:Zoom in");
  await app.waitUntil(() => app.accessibility("label:Reset view")?.disabled === false);
  await app.wait(500);
  // At 1.25x the image stays centred and 330 dp tall (top about y 265): (4, 120) is clear margin above it.
  await app.press(CANVAS, { position: { x: 4, y: 120 } });
  await app.waitUntil(() => !app.shows(OVERLAY), { timeout: 5000 });
  app.dispose();
}, 120_000);
