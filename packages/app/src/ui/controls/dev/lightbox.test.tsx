// The lightbox's closing and paging on the headless runs, unchanged by the move to NSH's zoom (a regression check: it
// passes before and after): Escape, the close button, a press on the image (it stays), a press beside it (it closes),
// and the arrow keys and the toolbar's previous / next page the gallery.
import { type App, expect, open, test } from "nsh/test";
import { zoomToolbarHitSlop } from "../zoomable-image";

const counter = (app: App) => app.texts().find((t) => / \/ 3$/.test(t)) ?? "";
const overlay = "id:attachment-lightbox-overlay";
// Two presses of one view within 500 ms are a double press (clicks: 2), which resets the zoom instead of closing.
const DOUBLE_PRESS_WINDOW = 600;

async function launch(): Promise<App> {
  const app = await open("./LightboxEntry.tsx", { platform: "macos", width: 1100, height: 900 });
  await app.press("id:open-lightbox");
  await app.waitFor("id:attachment-lightbox-canvas");
  await app.waitFor("id:attachment-lightbox-image");
  expect(counter(app)).toBe("1 / 3");
  return app;
}

test("Escape closes the lightbox", async () => {
  const app = await launch();
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.count(overlay) === 0);
  app.dispose();
});

test("the close button closes it", async () => {
  const app = await launch();
  await app.press("label:Close image");
  await app.waitUntil(() => app.count(overlay) === 0);
  app.dispose();
});

test("a press on the image keeps it open; a press beside the image closes it", async () => {
  const app = await launch();
  await app.press("id:attachment-lightbox-canvas", { position: { x: 550, y: 450 } });
  expect(app.count(overlay)).toBe(1);
  await app.wait(DOUBLE_PRESS_WINDOW);
  await app.press("id:attachment-lightbox-canvas", { position: { x: 4, y: 4 } });
  await app.waitUntil(() => app.count(overlay) === 0);
  app.dispose();
});

test("the Mac's fitted frame keeps the base lightbox fit size and is centred", async () => {
  const app = await launch();
  const canvas = app.layout("id:attachment-lightbox-canvas")!;
  const image = app.layout("id:attachment-lightbox-image")!;
  // Base f2629b0268 fitted frame: 853 × 640 in the 1100 × 900 lightbox (trace/height unchanged; 1 pt is pixel rounding); centred.
  expect(Math.abs(image.width - 853)).toBeLessThanOrEqual(1);
  expect(image.height).toBe(640);
  expect(Math.abs(image.x + image.width / 2 - (canvas.x + canvas.width / 2))).toBeLessThanOrEqual(1);
  app.dispose();
});

test("the arrow keys and the toolbar's previous / next page the gallery", async () => {
  const app = await launch();
  expect(app.count(overlay)).toBe(1);
  // The toolbar and the counter show under the pointer, as on the desktop: hover the lightbox first.
  await app.hover("id:attachment-lightbox");
  await app.keyboard.press("right");
  await app.waitUntil(() => counter(app) === "2 / 3");
  await app.keyboard.press("left");
  await app.waitUntil(() => counter(app) === "1 / 3");
  await app.press("label:Next image");
  await app.waitUntil(() => counter(app) === "2 / 3");
  await app.press("label:Previous image");
  await app.waitUntil(() => counter(app) === "1 / 3");
  app.dispose();
});

test("the Mac's 1280 lightbox toolbar actions stay 20 pt and reach 28 wide through their 8 pt gaps", async () => {
  const app = await open("./LightboxEntry.tsx", { platform: "macos", width: 1280, height: 800 });
  await app.press("id:open-lightbox");
  await app.waitFor("id:attachment-lightbox-canvas");
  await app.hover("id:attachment-lightbox");
  const slop = zoomToolbarHitSlop("pointer")!;
  expect(slop).toEqual({ top: 4, bottom: 4, left: 4, right: 4 });
  for (const selector of ["id:attachment-lightbox-zoom-in", "id:attachment-lightbox-reset", "label:Next image", "label:Close image"]) {
    const button = app.layout(selector)!;
    expect([button.width, button.height]).toEqual([20, 20]);
    expect(button.width + (slop.left ?? 0) + (slop.right ?? 0)).toBeGreaterThanOrEqual(28);
  }
  app.dispose();
});
