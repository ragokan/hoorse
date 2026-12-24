// The lightbox's closing and paging on the headless runs, unchanged by the move to NSH's zoom (a regression check: it
// passes before and after): Escape, the close button, a press on the image (it stays), a press beside it (it closes),
// and the arrow keys and the toolbar's previous / next page the gallery.
import { type App, expect, open, test } from "nsh/test";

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
  using app = await launch();
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.count(overlay) === 0);
});

test("the close button closes it", async () => {
  using app = await launch();
  await app.press("label:Close image");
  await app.waitUntil(() => app.count(overlay) === 0);
});

test("a press on the image keeps it open; a press beside the image closes it", async () => {
  using app = await launch();
  await app.press("id:attachment-lightbox-canvas", { position: { x: 550, y: 450 } });
  expect(app.count(overlay)).toBe(1);
  await app.wait(DOUBLE_PRESS_WINDOW);
  await app.press("id:attachment-lightbox-canvas", { position: { x: 4, y: 4 } });
  await app.waitUntil(() => app.count(overlay) === 0);
});

test("the Mac's fitted frame keeps the base lightbox fit size and is centred", async () => {
  using app = await launch();
  const canvas = app.layout("id:attachment-lightbox-canvas")!;
  const image = app.layout("id:attachment-lightbox-image")!;
  // Base f2629b0268 fitted frame: 853 × 640 in the 1100 × 900 lightbox (trace/height unchanged; 1 pt is pixel rounding); centred.
  expect(Math.abs(image.width - 853)).toBeLessThanOrEqual(1);
  expect(image.height).toBe(640);
  expect(Math.abs(image.x + image.width / 2 - (canvas.x + canvas.width / 2))).toBeLessThanOrEqual(1);
});

test("the arrow keys and the toolbar's previous / next page the gallery", async () => {
  using app = await launch();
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
});

test("the Mac's 1280 lightbox toolbar controls are 40 pt with 22 pt glyphs, 12 pt apart and 16 pt in from the top right", async () => {
  using app = await open("./LightboxEntry.tsx", { platform: "macos", width: 1280, height: 800 });
  await app.press("id:open-lightbox");
  await app.waitFor("id:attachment-lightbox-canvas");
  await app.hover("id:attachment-lightbox");
  const ids = ["zoom-in", "zoom-out", "reset", "next", "close"];
  for (const id of ids) {
    const button = app.layout(`id:attachment-lightbox-${id}`)!;
    expect([button.width, button.height]).toEqual([40, 40]);
    const icon = app.layout(`id:attachment-lightbox-${id}-icon`)!;
    expect([icon.width, icon.height]).toEqual([22, 22]);
  }
  const buttons = ids.map((id) => app.layout(`id:attachment-lightbox-${id}`)!);
  for (let i = 1; i < buttons.length; i++) {
    expect(buttons[i]!.x - (buttons[i - 1]!.x + buttons[i - 1]!.width)).toBe(12);
  }
  const toolbar = app.layout("id:attachment-lightbox-toolbar")!;
  expect(toolbar.x + toolbar.width).toBe(1280 - 16);
  expect(toolbar.y).toBe(16);
  // Disabled states stay: zoom out and reset at the fit, and no previous control on the first image.
  expect(app.accessibility("id:attachment-lightbox-zoom-in")?.disabled).toBe(false);
  expect(app.accessibility("id:attachment-lightbox-zoom-out")?.disabled).toBe(true);
  expect(app.accessibility("id:attachment-lightbox-reset")?.disabled).toBe(true);
  expect(app.accessibility("id:attachment-lightbox-next")?.disabled).toBe(false);
  expect(app.count("id:attachment-lightbox-previous")).toBe(0);
});

test("a toast raised while the lightbox is open shows in it, over the backdrop", async () => {
  using app = await launch();
  await app.host.send("lightbox.toast", "Couldn't save image");
  await app.waitFor(`${overlay} >> id:toast`);
});
