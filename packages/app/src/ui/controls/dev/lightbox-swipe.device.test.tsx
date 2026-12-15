// Gallery swipes on the Android phone: a horizontal swipe at the fit pages the lightbox forward and back;
// a zoomed horizontal drag pans and does not page; an interrupted slide-in keeps the new page and centres the frame;
// reset settles the frame back at its fit. (Two-finger pinch hand-off is covered by the headless/unit latch tests:
// the device test API drives one finger.)
//   scripts/device-test.sh android src/ui/controls/dev/lightbox-swipe.device.test.tsx
import { type App, expect, open, test } from "nsh/test";

const CANVAS = "id:attachment-lightbox-canvas";
const IMAGE = "id:attachment-lightbox-image";
const counter = (app: App) => app.texts().find((t) => / \/ 3$/.test(t)) ?? "";

async function centred(app: App): Promise<number> {
  const canvas = app.layout(CANVAS)!;
  const image = app.layout(IMAGE)!;
  return (canvas.width - image.width) / 2;
}

test("android phone: lightbox swipes page forward and back; zoomed drags and interrupted swipes settle centred", async () => {
  const app = await open("./SwipeGalleryEntry.tsx", { platform: "android" });
  await app.press("id:open-swipe");
  await app.waitFor(CANVAS);
  await app.waitFor(IMAGE);
  await app.waitUntil(() => app.viewStyle(IMAGE)?.effectiveOpacity === 1);
  expect(counter(app)).toBe("1 / 3");
  expect(Math.abs(app.layout(IMAGE)!.x - (await centred(app)))).toBeLessThanOrEqual(1);

  await app.drag(CANVAS, { x: -300, y: 0 });
  await app.waitUntil(() => counter(app) === "2 / 3");
  // Interrupt the slide-in with a second drag held long enough for the stale slide-in to have finished.
  await app.dragAndHold(CANVAS, { x: 40, y: 0 }, { hold: 20 });
  await app.wait(260);
  expect(app.layout(IMAGE)!.x).toBeGreaterThan((await centred(app)) + 10);
  await app.drop();
  await app.wait(350);
  expect(counter(app)).toBe("2 / 3");
  expect(Math.abs(app.layout(IMAGE)!.x - (await centred(app)))).toBeLessThanOrEqual(1);

  await app.drag(CANVAS, { x: 300, y: 0 });
  await app.waitUntil(() => counter(app) === "1 / 3");
  await app.wait(350);
  expect(Math.abs(app.layout(IMAGE)!.x - (await centred(app)))).toBeLessThanOrEqual(1);

  // Zoomed in, a horizontal drag is a pan: the page stays. Reset settles back at the centred fit.
  await app.press("label:Zoom in");
  await app.waitUntil(() => app.accessibility("label:Reset view")?.disabled === false);
  await app.drag(CANVAS, { x: -150, y: 0 });
  await app.wait(300);
  expect(counter(app)).toBe("1 / 3");
  await app.press("label:Reset view");
  await app.wait(450);
  expect(app.accessibility("label:Reset view")?.disabled).toBe(true);
  expect(app.accessibility("label:Zoom out")?.disabled).toBe(true);
  expect(Math.abs(app.layout(IMAGE)!.x - (await centred(app)))).toBeLessThanOrEqual(1);
});
