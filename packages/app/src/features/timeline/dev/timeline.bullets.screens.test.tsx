// The desktop's list bullets as a real macOS window draws them, against `disc`.
//   nsh test --target macos src/features/timeline/dev/timeline.bullets.screens.test.tsx
// Headless runs draw nothing, so there they check only that the pages open and the text sizes.
import { type App, expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";
import { type Pixels, pngSize, readPng } from "./png";

// Chromium's disc, measured in its headless shell at 2x with `-webkit-font-smoothing: antialiased`: how far across, and
// how far below the top of the item's first line its middle is, beside 16 px text in 22 px lines (the Markdown page's)
// and 15 px in 21 (compact Markdown's, at the UI's base size).
const DISC: Record<number, { across: number; middle: number }> = { 15: { across: 5, middle: 11.48 }, 16: { across: 5, middle: 11.98 } };
const [WIDTH, HEIGHT] = [1100, 900];

await warmUp("./Entry.tsx", { platform: "macos", width: WIDTH, height: HEIGHT });
await warmUp("../../../../dev/FixtureApp.tsx", { platform: "macos", width: WIDTH, height: HEIGHT });

/** The bright blob in a region (points): its middle (weighted by brightness) and how wide and tall its core is. */
function blob(image: Pixels, scale: number, region: { x: number; y: number; width: number; height: number }) {
  const [x0, y0] = [Math.round(region.x * scale), Math.round(region.y * scale)];
  const [x1, y1] = [Math.round((region.x + region.width) * scale), Math.round((region.y + region.height) * scale)];
  const luma = (x: number, y: number) => {
    const i = (y * image.width + x) * image.channels;
    return 0.2126 * image.data[i]! + 0.7152 * image.data[i + 1]! + 0.0722 * image.data[i + 2]!;
  };
  let [low, high] = [255, 0];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) [low, high] = [Math.min(low, luma(x, y)), Math.max(high, luma(x, y))];
  if (high - low < 60) return null;
  const core = (low + high) / 2;
  let [weight, sumY, left, right, top, bottom] = [0, 0, Infinity, -Infinity, Infinity, -Infinity];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const l = luma(x, y) - low - 10;
      if (l > 0) [weight, sumY] = [weight + l, sumY + l * (y + 0.5)];
      if (luma(x, y) >= core) [left, right, top, bottom] = [Math.min(left, x), Math.max(right, x), Math.min(top, y), Math.max(bottom, y)];
    }
  }
  return { middle: sumY / weight / scale, width: (right - left + 1) / scale, height: (bottom - top + 1) / scale };
}

/** Checks each item's bullet, beside text of the size given, in a screenshot of what the window shows now. */
async function checkBullets(app: App, items: readonly (readonly [string, number])[]) {
  let shot: Uint8Array;
  try {
    shot = await app.screenshot();
  } catch (error) {
    if (/real platform/.test(String(error))) return;
    throw error;
  }
  // The web target's screenshots are RGB and its disc is the browser's own at 1x default smoothing: not the 2x antialiased reference below (the macOS window's are RGBA).
  if (shot[25] !== 6) return;
  const scale = pngSize(shot).width / WIDTH;
  // The macOS screenshot is 1x (1100 px for a 1100 pt window) where the Chromium reference was measured at 2x: a core pixel of quantization is 1 pt here, so the size tolerance grows by half a device pixel.
  const sizeTol = 0.75 + 0.5 / scale;
  const lines = items.map(([item, size]) => [item, DISC[size]!, app.layout(`id:page-markdown >> text:${item}`)!] as const);
  const image = readPng(shot, {
    width: Math.ceil(Math.max(...lines.map(([, , line]) => line.x)) * scale),
    height: Math.ceil(Math.max(...lines.map(([, , line]) => line.y + 24)) * scale),
  });
  for (const [item, disc, line] of lines) {
    const dot = blob(image, scale, { x: line.x - 24, y: line.y - 2, width: 21, height: 26 });
    if (!dot) throw new Error(`no bullet drawn beside "${item}"`);
    expect(Math.abs(dot.middle - line.y - disc.middle)).toBeLessThan(0.5);
    expect(Math.abs(dot.width - disc.across)).toBeLessThan(sizeTol);
    expect(Math.abs(dot.height - disc.across)).toBeLessThan(sizeTol);
  }
}

// The sizes the discs above were measured at, set as a saved setting (the Mac's defaults are 13.5 now).
const MEASURED_SIZES = JSON.stringify({ uiBaseFontSize: 15, contentFontSize: 16 });
// Sizes chosen after the type-scale migration (which drops a saved 15 / 16 / 15 as the old defaults) are kept.
const MIGRATED = { "@hoorse:type-scale": "2" };
test("a bullet draws Chromium's disc beside its item's first line", async () => {
  const app = await open("./Entry.tsx", { platform: "macos", width: WIDTH, height: HEIGHT, storage: { ...MIGRATED, "@hoorse:app-settings": MEASURED_SIZES } });
  await app.waitFor("id:page-markdown");
  expect(app.spanStyle("id:page-markdown >> text:First item").fontSize).toBe(16);
  await checkBullets(app, [
    ["First item", 16],
    ["Second item with code", 16],
    ["Third item", 16],
  ]);
  // Compact Markdown's, at the page's end: its line is shorter than the glyph's own (macOS drew none before the patch).
  for (let i = 0; i < 10 && (app.layout("id:page-markdown >> text:A compact item")?.y ?? Infinity) + 26 > HEIGHT; i++) {
    await app.scroll("id:page-markdown", 600);
  }
  expect(app.spanStyle("id:page-markdown >> text:A compact item").fontSize).toBe(15);
  await checkBullets(app, [["A compact item", 15]]);
});

// The session timeline over the fixtures, at every text size the settings allow: a bullet draws beside the fixture's
// "No new dependencies" item (a text run of its own). With BULLET_GLYPH's old line heights none drew there at 11, 14,
// 15, 17, 18, 20 and 21 px on an earlier NSH version, while this file's Markdown page still drew its 15 and 16 px ones:
// the timeline's marker is laid out again in a box its line's height rather than drawn from the frame NSH measured, and
// CoreText finds no room in that box for a line whose baseline falls below it.
const SETTINGS_KEY = "@hoorse:app-settings";
const ITEM = "No new dependencies";
for (const size of [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]) {
  test(`a bullet draws beside the session timeline's list items at ${size} px`, async () => {
    const app = await open("../../../../dev/FixtureApp.tsx", {
      platform: "macos",
      width: WIDTH,
      height: HEIGHT,
      storage: { ...MIGRATED, [SETTINGS_KEY]: JSON.stringify({ contentFontSize: size }) },
    });
    await app.press("Harden the webhook dispatcher");
    await app.waitFor("id:agent-stream-list", { timeout: 15_000 });
    const target = `id:agent-stream-list >> text:${ITEM}`;
    const inView = () => {
      const y = app.layout(target)?.y ?? -1e9;
      // The steps are 300, so the band must be wider than that. The list starts 44 px down: 120 down is clear of its top edge.
      // At 200 an item at 198 stepped on into the history start, where its row was recycled and never came back (16 px, auto).
      return y >= 120 && y < HEIGHT - 200;
    };
    for (let i = 0; i < 80 && !inView(); i++) {
      await app.scroll("id:agent-stream-list", (app.layout(target)?.y ?? -1e9) < 200 ? -300 : 300);
    }
    expect(inView()).toBe(true);
    // Off the sidebar row the press left the pointer on, whose hover card would cover the list.
    await app.hover("id:agent-stream-list >> text:Jitter trades a little average latency for far fewer thundering herds.");
    await app.wait(400);
    expect(app.spanStyle(target).fontSize).toBe(size);
    let shot: Uint8Array;
    try {
      shot = await app.screenshot();
    } catch (error) {
      if (/real platform/.test(String(error))) return;
      throw error;
    }
    // The app's window opens at the size it saves, not the test's: scale by what it shows. The web target's screenshots are RGB (its agent reads no window state): no window to scale by, and its disc is the browser's own.
    if (shot[25] !== 6) return;
    const scale = pngSize(shot).width / (app.window("main").state()?.contentBounds.size.width ?? WIDTH);
    const line = app.layout(target)!;
    const image = readPng(shot, {
      width: Math.ceil(line.x * scale),
      height: Math.ceil((line.y + line.height + 4) * scale),
    });
    const dot = blob(image, scale, { x: line.x - 26, y: line.y - 2, width: 24, height: line.height + 4 });
    if (!dot) throw new Error(`no bullet drawn beside "${ITEM}" at ${size} px`);
    // A round disc about a third of the text's size across, its middle within the item's first line.
    expect(dot.width).toBeGreaterThan(size * 0.25);
    expect(dot.width).toBeLessThan(size * 0.5);
    expect(Math.abs(dot.height - dot.width)).toBeLessThanOrEqual(1);
    expect(dot.middle - line.y).toBeGreaterThan(0);
    expect(dot.middle - line.y).toBeLessThan(line.height);
  });
}
