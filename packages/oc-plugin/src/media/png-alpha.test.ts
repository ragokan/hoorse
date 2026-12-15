import { expect, test } from "bun:test";
import { encodePng, flatPng, noisePng, screenshotPng } from "./fixtures/png";
import { pngHasTransparency } from "./png-alpha";

/** Bun's encoder writes adaptive filters, Paeth and Average included. */
const reencoded = async (png: Uint8Array) => new Bun.Image(png).png().bytes();

test("an opaque RGBA screenshot can become a JPEG", async () => {
  const png = screenshotPng(300, 120);
  expect(pngHasTransparency(png)).toBe(false);
  expect(pngHasTransparency(await reencoded(png))).toBe(false);
});

test("transparent pixels keep a PNG a PNG", async () => {
  expect(pngHasTransparency(screenshotPng(300, 120, 1, 0))).toBe(true);
  expect(pngHasTransparency(noisePng(200, 100))).toBe(true);
  expect(pngHasTransparency(await reencoded(noisePng(200, 100)))).toBe(true);
});

test("a few transparent pixels do not count", () => {
  const png = encodePng(100, 100, (x, y) => [10, 20, 30, x < 4 && y < 4 ? 0 : 255]);
  expect(pngHasTransparency(png)).toBe(false);
});

test("anything it cannot read counts as transparent", () => {
  const png = screenshotPng(40, 40);
  expect(pngHasTransparency(png.subarray(0, 60))).toBe(true);
  expect(pngHasTransparency(new Uint8Array(64))).toBe(true);
});

test("scanlines past what the header describes are not inflated", () => {
  // An opaque 40x40 image followed by 80 MB of zeros that a decoder would have to hold.
  expect(pngHasTransparency(flatPng(40, 40))).toBe(false);
  expect(pngHasTransparency(flatPng(40, 40, 80 * 1024 * 1024))).toBe(true);
});
