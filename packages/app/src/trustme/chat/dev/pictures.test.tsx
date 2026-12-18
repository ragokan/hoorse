// show_image's row in Trustme's chat (src/trustme/genui/pictures.tsx) over the agent page fixture: the Packing chat, where the
// agent drew a daisy and showed it. Run from packages/app: nsh test src/trustme/chat/dev/pictures.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { PACKING_SESSION_ID, PICTURE_CAPTION, PICTURE_REPLY, PICTURE_SIZE } from "./picture-chat";

const ROUTE_KEY = "@hoorse:app/last-route";
const TILE = "id:trustme-pictures >> id:tool-image-tile";

async function start(options: { platform: "ios" | "macos"; width?: number; height?: number }): Promise<App> {
  const app = await open("./Entry.tsx", {
    ...options,
    storage: { [ROUTE_KEY]: JSON.stringify({ kind: "session", hostId: "local", sessionId: PACKING_SESSION_ID }) },
    colorScheme: "dark",
  });
  await app.waitFor("id:session-header", { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await app.waitFor("id:trustme-pictures", { timeout: 20_000 });
  return app;
}

/** The tile keeps the picture's 4:3 shape (to a pixel of rounding). */
function expectPictureShape(box: { width: number; height: number }) {
  expect(Math.abs(box.width * PICTURE_SIZE.height - box.height * PICTURE_SIZE.width)).toBeLessThanOrEqual(PICTURE_SIZE.width);
}

test("phone: the shown picture fills the column in its own shape, in place of the tool row, and opens the lightbox", async () => {
  using app = await start({ platform: "ios" });
  await app.waitFor(`text:${PICTURE_REPLY}`);
  // One picture, drawn by the row: no thumbnail strip under it and no show_image tool row.
  expect(app.count("id:tool-image-tile")).toBe(1);
  expect(app.count("id:tool-image-gallery")).toBe(0);
  expect(app.count("text:/show_image|Show image/")).toBe(0);
  expect(app.count(`text:${PICTURE_CAPTION}`)).toBe(1);
  // The person reads the picture, never where it is kept.
  expect(app.count("text:/images\\//")).toBe(0);
  const box = app.layout(TILE)!;
  const column = app.layout("id:trustme-pictures")!;
  expect(box.width).toBeGreaterThan(300);
  expect(Math.round(box.width)).toBe(Math.round(Math.min(column.width, 420)));
  expectPictureShape(box);
  await app.press(TILE);
  await app.waitFor("id:attachment-lightbox-image");
  await app.press("id:attachment-lightbox-close");
  await app.waitUntil(() => app.count("id:attachment-lightbox-image") === 0);
});

test("desktop: the shown picture fits the 420 pt square in its own shape", async () => {
  using app = await start({ platform: "macos", width: 1200, height: 800 });
  expect(app.count("id:tool-image-tile")).toBe(1);
  const box = app.layout(TILE)!;
  expect(Math.round(box.width)).toBe(420);
  expect(Math.round(box.height)).toBe(315);
  expectPictureShape(box);
});