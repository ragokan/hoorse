// The lightbox's gallery pages on touch: a horizontal swipe at the fit pages the gallery, and the toolbar's next still does.
import { type App, expect, open, test } from "nsh/test";
import { onImageAt, swipeCancelAt, swipeCommits, swipeDirectionAt } from "../zoomable-image";

const IPAD = { platform: "ios" as const, width: 834, height: 1194 };
const ANDROID = { platform: "android" as const, width: 412, height: 915 };
const CANVAS = "id:attachment-lightbox-canvas";

const counter = (app: App) => app.texts().find((t) => / \/ 3$/.test(t)) ?? "";

/** One finger from `from` by `by` points, in `steps` moves, on the lightbox canvas. */
async function drag(app: App, from: { x: number; y: number }, by: { x: number; y: number }, steps = 5) {
  await app.touch([
    {
      id: 1,
      actions: [
        { type: "down", target: CANVAS, position: from },
        ...Array.from({ length: steps }, (_, i) => ({
          type: "move" as const,
          position: { x: from.x + (by.x * (i + 1)) / steps, y: from.y + (by.y * (i + 1)) / steps },
        })),
        { type: "up" as const },
      ],
    },
  ]);
}

async function launch(size: typeof IPAD | typeof ANDROID): Promise<App> {
  const app = await open("./LightboxEntry.tsx", size);
  await app.press("id:open-lightbox");
  await app.waitFor(CANVAS);
  await app.waitFor("id:attachment-lightbox-image");
  expect(counter(app)).toBe("1 / 3");
  return app;
}

for (const [name, size, from] of [
  ["iPad", IPAD, { x: 600, y: 500 }],
  ["Android", ANDROID, { x: 300, y: 450 }],
] as const) {
  test(`${name}: a swipe left at the fit goes to the next image, and a swipe right goes back`, async () => {
    using app = await launch(size);
    await drag(app, from, { x: -300, y: 0 });
    await app.waitUntil(() => counter(app) === "2 / 3");
    await drag(app, from, { x: 300, y: 0 });
    await app.waitUntil(() => counter(app) === "1 / 3");
    // The toolbar's Next still pages too.
    await app.press("label:Next image");
    await app.waitUntil(() => counter(app) === "2 / 3");
  });
}

test("Android phone: the lightbox toolbar controls stay 44 pt targets with 20 pt glyphs, 4 pt apart and 8 pt in", async () => {
  using app = await launch(ANDROID);
  const ids = ["zoom-in", "zoom-out", "reset", "next", "close"];
  for (const id of ids) {
    const button = app.layout(`id:attachment-lightbox-${id}`)!;
    expect([button.width, button.height]).toEqual([44, 44]);
    const icon = app.layout(`id:attachment-lightbox-${id}-icon`)!;
    expect([icon.width, icon.height]).toEqual([20, 20]);
  }
  const buttons = ids.map((id) => app.layout(`id:attachment-lightbox-${id}`)!);
  for (let i = 1; i < buttons.length; i++) {
    expect(buttons[i]!.x - (buttons[i - 1]!.x + buttons[i - 1]!.width)).toBe(4);
  }
  const toolbar = app.layout("id:attachment-lightbox-toolbar")!;
  expect(ANDROID.width - (toolbar.x + toolbar.width)).toBe(8);
  expect(toolbar.y).toBe(8);
  expect(app.accessibility("id:attachment-lightbox-zoom-in")?.disabled).toBe(false);
  expect(app.accessibility("id:attachment-lightbox-zoom-out")?.disabled).toBe(true);
  expect(app.accessibility("id:attachment-lightbox-reset")?.disabled).toBe(true);
  expect(app.count("id:attachment-lightbox-previous")).toBe(0);
});

test("swipes at the first and last images do nothing (no wrap-around)", async () => {
  const app = await launch(ANDROID);
  // At the first image a swipe right has no previous page.
  await drag(app, { x: 120, y: 450 }, { x: 260, y: 0 });
  await app.wait(300);
  expect(counter(app)).toBe("1 / 3");
  // Go to the last image by swiping left twice.
  await drag(app, { x: 320, y: 450 }, { x: -280, y: 0 });
  await app.waitUntil(() => counter(app) === "2 / 3");
  await drag(app, { x: 320, y: 450 }, { x: -280, y: 0 });
  await app.waitUntil(() => counter(app) === "3 / 3");
  // At the last image a swipe left has no next page.
  await drag(app, { x: 320, y: 450 }, { x: -280, y: 0 });
  await app.wait(300);
  expect(counter(app)).toBe("3 / 3");
});

test("zoom gating: a swipe only starts at the fit and with one finger (zoomed drags pan, two fingers pinch)", () => {
  expect(swipeDirectionAt(1, -40, 0, 1)).toBe(1);
  expect(swipeDirectionAt(1, 40, 0, 1)).toBe(-1);
  expect(swipeDirectionAt(1, -40, 50, 1)).toBeNull();
  expect(swipeDirectionAt(1, -4, 0, 1)).toBeNull();
  // Zoomed in (scale > fit + ε): horizontal drags pan the image, never navigate.
  expect(swipeDirectionAt(1.25, -120, 0, 1)).toBeNull();
  expect(swipeDirectionAt(8, 120, 0, 1)).toBeNull();
  // Two active touches are a pinch, left to the scroll view.
  expect(swipeDirectionAt(1, -120, 0, 2)).toBeNull();
});

test("an active swipe latches cancel for a late second finger, zoom or pending reset", () => {
  expect(swipeCancelAt(1, 1, false)).toBe(false);
  expect(swipeCancelAt(1, 2, false)).toBe(true);
  expect(swipeCancelAt(1.25, 1, false)).toBe(true);
  expect(swipeCancelAt(1, 1, true)).toBe(true);
});

test("release commits only when horizontally dominant, over 25 % of the width or a fling; no distance cap", () => {
  // 384 wide: 96 pt threshold (the old 72 pt cap is gone); 800 wide: 200 pt.
  expect(swipeCommits(-100, 0, 0, 384, true)).toBe(true);
  expect(swipeCommits(-90, 0, 0, 384, true)).toBe(false);
  expect(swipeCommits(-210, 0, 0, 800, true)).toBe(true);
  // Vertical dominance never commits, even far enough or fast enough.
  expect(swipeCommits(-100, 150, 0, 384, true)).toBe(false);
  expect(swipeCommits(-30, 40, -800, 384, true)).toBe(false);
  // A short fling in the drag's direction commits; a counter-fling does not.
  expect(swipeCommits(-20, 0, -600, 384, true)).toBe(true);
  expect(swipeCommits(20, 0, 600, 384, true)).toBe(true);
  expect(swipeCommits(-20, 0, 600, 384, true)).toBe(false);
  expect(swipeCommits(-20, 0, 0, 384, true)).toBe(false);
  // No page in that direction, or no width, never commits.
  expect(swipeCommits(-120, 0, 0, 384, false)).toBe(false);
  expect(swipeCommits(-120, 0, 0, 0, true)).toBe(false);
});

test("zoomed 2×/4× and scrolled right, the scaled margin is still image on the Mac and a phone", () => {
  const phone = { view: { width: 384, height: 832 }, fit: { width: 352, height: 264 } };
  const mac = { view: { width: 1100, height: 900 }, fit: { width: 853.3333333333334, height: 640 } };
  for (const { view, fit } of [phone, mac]) {
    const margin = (view.width - fit.width) / 2;
    for (const zoom of [2, 4]) {
      // Scrolled fully to the right: content is the viewport scaled by zoom; the image's real left is margin·zoom − offset.
      const offset = { x: view.width * (zoom - 1), y: 0 };
      const left = margin * zoom - offset.x;
      const right = left + fit.width * zoom;
      const pressX = right - 12;
      expect(pressX).toBeLessThan(view.width);
      expect(onImageAt(view, fit, zoom, offset, margin, { x: pressX, y: view.height / 2 })).toBe(true);
      // The old centred formula would have counted the right band as outside.
      expect(pressX).toBeGreaterThan(Math.max(0, (view.width - fit.width * zoom) / 2) - offset.x + fit.width * zoom);
      expect(zoom).toBeGreaterThan(1);
      // Really outside the image to the right is still outside.
      expect(onImageAt(view, fit, zoom, offset, margin, { x: view.width - 1, y: view.height / 2 })).toBe(false);
    }
  }
});

test("a press in the dark margin at fit still closes the phone viewer", async () => {
  const app = await open("./LightboxEntry.tsx", { platform: "android", width: 384, height: 832 });
  await app.press("id:open-lightbox");
  await app.waitFor(CANVAS);
  await app.waitFor("id:attachment-lightbox-image");
  expect(onImageAt({ width: 384, height: 832 }, { width: 352, height: 264 }, 1, { x: 0, y: 0 }, 16, { x: 4, y: 400 })).toBe(false);
  await app.press(CANVAS, { position: { x: 4, y: 400 } });
  await app.waitUntil(() => !app.shows("id:attachment-lightbox-overlay"));
});

test("a second finger landing after a swipe started latches cancel and does not page", async () => {
  using app = await launch(ANDROID);
  // Finger 1 alone moves far enough to claim the swipe and start dragging the frame.
  await app.touch([
    {
      id: 1,
      actions: [
        { type: "down", target: CANVAS, position: { x: 320, y: 450 } },
        { type: "move", position: { x: 270, y: 450 } },
      ],
    },
  ]);
  await app.wait(30);
  // Finger 2 lands late while finger 1 keeps dragging past the commit distance: the move and release both
  // see two active touches and cancel the swipe (red on 3bcc3cd07f: it paged to 2 / 3).
  await app.touch([
    { id: 1, actions: [{ type: "move", position: { x: 120, y: 450 } }, { type: "move", position: { x: 80, y: 450 } }, { type: "up" }] },
    { id: 2, actions: [{ type: "down", target: CANVAS, position: { x: 350, y: 450 } }, { type: "up" }] },
  ]);
  await app.wait(400);
  expect(counter(app)).toBe("1 / 3");
  // The cancelled gesture does not leave the next swipe latched off.
  await drag(app, { x: 300, y: 450 }, { x: -300, y: 0 });
  await app.waitUntil(() => counter(app) === "2 / 3");
});

test("a two-finger pinch on the image is not a page swipe and leaves the page where it was", async () => {
  using app = await launch(ANDROID);
  await app.touch([
    {
      id: 1,
      actions: [
        { type: "down", target: CANVAS, position: { x: 150, y: 450 } },
        { type: "move", position: { x: 70, y: 450 } },
        { type: "up" },
      ],
    },
    {
      id: 2,
      actions: [
        { type: "down", target: CANVAS, position: { x: 260, y: 450 } },
        { type: "move", position: { x: 340, y: 450 } },
        { type: "up" },
      ],
    },
  ]);
  await app.wait(300);
  expect(counter(app)).toBe("1 / 3");
});

test("a vertical drag at the fit is not a page swipe", async () => {
  using app = await launch(ANDROID);
  await drag(app, { x: 200, y: 350 }, { x: 0, y: 220 });
  await app.wait(300);
  expect(counter(app)).toBe("1 / 3");
});
