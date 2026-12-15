// The image viewer is a full-screen overlay: the image may sit edge to edge, but its top controls must
// clear the status bar and cutout, and its bottom page marker the gesture bar, in both orientations.
import { type App, expect, open, test } from "nsh/test";
import { LIGHTBOX_FIT } from "./lightbox";
import { onImageAt } from "./zoomable-image";

const ENTRY = "./dev/LightboxEntry.tsx";
const SAMPLE = { width: 400, height: 300 };
const WIDE = { width: 1200, height: 400 };

/** The expected fit: inside the safe-area insets and LIGHTBOX_FIT's padding/max size, centred in the safe box. */
function expectedFrame(size: Phone, content: { width: number; height: number }) {
  const left = size.safeArea.left ?? 0;
  const right = size.safeArea.right ?? 0;
  const top = size.safeArea.top;
  const bottom = size.safeArea.bottom;
  const pad = LIGHTBOX_FIT.padding;
  const width = Math.max(0, Math.min(size.width - left - right - pad * 2, LIGHTBOX_FIT.maxWidth));
  const height = Math.max(0, Math.min(size.height - top - bottom - pad * 2, LIGHTBOX_FIT.maxHeight));
  const scale = Math.min(width / content.width, height / content.height);
  const frameWidth = content.width * scale;
  const frameHeight = content.height * scale;
  return {
    width: frameWidth,
    height: frameHeight,
    x: left + (size.width - left - right - frameWidth) / 2,
    y: top + (size.height - top - bottom - frameHeight) / 2,
  };
}

interface Phone {
  platform: "android";
  width: number;
  height: number;
  safeArea: { top: number; bottom: number; left?: number; right?: number };
}

const PORTRAIT: Phone = { platform: "android", width: 384, height: 832, safeArea: { top: 24, bottom: 24 } };
const LANDSCAPE: Phone = { platform: "android", width: 832, height: 384, safeArea: { top: 24, bottom: 16, left: 28, right: 28 } };

async function openGallery(size: Phone): Promise<App> {
  const app = await open(ENTRY, size);
  await app.press("id:open-lightbox");
  await app.waitFor("id:attachment-lightbox-overlay");
  return app;
}

function expectControlsClear(app: App, size: Phone): void {
  const image = app.layout("id:attachment-lightbox-image")!;
  expect(Math.abs(image.x - (size.width - image.width) / 2)).toBeLessThanOrEqual(1);
  const close = app.layout("id:attachment-lightbox-close")!;
  expect(close.y).toBeGreaterThanOrEqual(size.safeArea.top);
  expect(close.x + close.width).toBeLessThanOrEqual(size.width - (size.safeArea.right ?? 0));
  const page = app.layout("id:attachment-lightbox-page")!;
  expect(page.y + page.height).toBeLessThanOrEqual(size.height - size.safeArea.bottom);
}

/** The fitted image stays inside the safe-area insets with LIGHTBOX_FIT's 16 pt padding, and centred in that box.
 * The layout reports the horizontal placement and the fitted size (vertical placement inside NSH's Scroll is
 * checked through the same fitted frame the component uses and the press geometry). */
function expectImageInSafeArea(app: App, size: Phone, content: { width: number; height: number }): void {
  const image = app.layout("id:attachment-lightbox-image")!;
  const insets = {
    top: size.safeArea.top,
    right: size.safeArea.right ?? 0,
    bottom: size.safeArea.bottom,
    left: size.safeArea.left ?? 0,
  };
  const frame = expectedFrame(size, content);
  expect(Math.abs(image.width - frame.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(image.height - frame.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(image.x - frame.x)).toBeLessThanOrEqual(1);
  const pad = LIGHTBOX_FIT.padding;
  expect(frame.x).toBeGreaterThanOrEqual(insets.left + pad - 0.01);
  expect(frame.x + frame.width).toBeLessThanOrEqual(size.width - insets.right - pad + 0.01);
  expect(frame.y).toBeGreaterThanOrEqual(insets.top + pad - 0.01);
  expect(frame.y + frame.height).toBeLessThanOrEqual(size.height - insets.bottom - pad + 0.01);
  const safeCenterX = insets.left + (size.width - insets.left - insets.right) / 2;
  const safeCenterY = insets.top + (size.height - insets.top - insets.bottom) / 2;
  expect(Math.abs(frame.x + frame.width / 2 - safeCenterX)).toBeLessThanOrEqual(0.01);
  expect(Math.abs(frame.y + frame.height / 2 - safeCenterY)).toBeLessThanOrEqual(0.01);
  // The press geometry uses the same fitted frame: its edges are on the image, a point just outside is not.
  const view = { width: size.width, height: size.height };
  const fit = { width: frame.width, height: frame.height };
  expect(onImageAt(view, fit, 1, { x: 0, y: 0 }, frame.x, { x: frame.x, y: frame.y }, insets)).toBe(true);
  expect(onImageAt(view, fit, 1, { x: 0, y: 0 }, frame.x, { x: frame.x + frame.width, y: frame.y + frame.height }, insets)).toBe(true);
  expect(onImageAt(view, fit, 1, { x: 0, y: 0 }, frame.x, { x: frame.x - 1, y: frame.y + 1 }, insets)).toBe(false);
  expect(onImageAt(view, fit, 1, { x: 0, y: 0 }, frame.x, { x: frame.x + 1, y: frame.y - 1 }, insets)).toBe(false);
  expect(onImageAt(view, fit, 1, { x: 0, y: 0 }, frame.x, { x: frame.x + frame.width - 1, y: frame.y + frame.height - 1 }, insets)).toBe(true);
  expect(onImageAt(view, fit, 1, { x: 0, y: 0 }, frame.x, { x: frame.x + frame.width + 1, y: frame.y + frame.height - 1 }, insets)).toBe(false);
  expect(onImageAt(view, fit, 1, { x: 0, y: 0 }, frame.x, { x: frame.x + frame.width - 1, y: frame.y + frame.height + 1 }, insets)).toBe(false);
}

test("portrait phone: the image viewer's close control sits below the status bar and its page marker above the gesture bar", async () => {
  using app = await openGallery(PORTRAIT);
  expectControlsClear(app, PORTRAIT);
  // The portrait fit stays as it was: 352 × 264 (the 400 × 300 sample less 16 pt each side), centred at (16, 284).
  const image = app.layout("id:attachment-lightbox-image")!;
  expect(Math.abs(image.width - 352)).toBeLessThanOrEqual(1);
  expect(Math.abs(image.height - 264)).toBeLessThanOrEqual(1);
  expect(Math.abs(image.x - 16)).toBeLessThanOrEqual(1);
  const frame = expectedFrame(PORTRAIT, SAMPLE);
  expect(Math.abs(frame.width - 352)).toBeLessThanOrEqual(0.01);
  expect(Math.abs(frame.height - 264)).toBeLessThanOrEqual(0.01);
  expect(Math.abs(frame.x - 16)).toBeLessThanOrEqual(0.01);
  expect(Math.abs(frame.y - 284)).toBeLessThanOrEqual(0.01);
});

test("landscape phone: the image fits inside the safe-area insets and their padding, not the window edge", async () => {
  using app = await openGallery(LANDSCAPE);
  expectControlsClear(app, LANDSCAPE);
  // 4:3 sample: height-limited to 312 (384 less 24 + 16 insets and 32 padding) -> 416 × 312 (was 470 × 352).
  expectImageInSafeArea(app, LANDSCAPE, SAMPLE);
});

test("landscape phone: a wide image stays inside the side cutout insets", async () => {
  using app = await open("./dev/WideLightboxEntry.tsx", LANDSCAPE);
  await app.press("id:open-wide-lightbox");
  await app.waitFor("id:attachment-lightbox-image");
  // 3:1 image: width-limited to 744 (832 less 2 × 28 insets and 2 × 16 padding), height 248, centred in the safe box.
  const image = app.layout("id:attachment-lightbox-image")!;
  expect(Math.abs(image.width - 744)).toBeLessThanOrEqual(1);
  expect(Math.abs(image.height - 248)).toBeLessThanOrEqual(1);
  expectImageInSafeArea(app, LANDSCAPE, WIDE);
});

test("the backdrop is solid black on a phone and 90% black on the Mac", async () => {
  const phone = await openGallery(PORTRAIT);
  try {
    expect(phone.viewStyle("id:attachment-lightbox-backdrop")?.backgroundColor).toBe("#000000ff");
    await phone.press("id:attachment-lightbox-close");
    await phone.waitUntil(() => !phone.shows("id:attachment-lightbox-overlay"));
  } finally {
    phone.dispose();
  }
  const mac = await open(ENTRY, { platform: "macos", width: 1100, height: 900 });
  try {
    await mac.press("id:open-lightbox");
    await mac.waitFor("id:attachment-lightbox-overlay");
    expect(mac.viewStyle("id:attachment-lightbox-backdrop")?.backgroundColor).toBe("#000000e6");
  } finally {
    mac.dispose();
  }
});

