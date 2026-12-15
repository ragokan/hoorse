import { expect, setDefaultTimeout, test } from "bun:test";
import { downscale, MAX_EDGE, MAX_PIXELS } from "./downscale";
import { flatPng, noisePng, photoPng, screenshotPng } from "./fixtures/png";

// Encoding a multi-megapixel image takes seconds of CPU, more on a busy CI host.
setDefaultTimeout(30_000);

const inline = (mime: string, bytes: Uint8Array) => ({
  mime,
  base64: Buffer.from(bytes).toString("base64"),
});
const size = (base64: string) => new Bun.Image(Buffer.from(base64, "base64")).metadata();

test("a large opaque PNG goes as a JPEG at most MAX_EDGE on the long edge", async () => {
  const source = inline("image/png", photoPng(3000, 900));
  const result = await downscale(source);
  expect(result.mime).toBe("image/jpeg");
  expect(await size(result.base64)).toMatchObject({ width: MAX_EDGE, height: 470 });
  expect(result.base64.length).toBeLessThan(source.base64.length);
  expect(await downscale(source)).toEqual(result);
});

test("an image the cache has forgotten downscales to the same bytes again", async () => {
  // A Claude session is resumed only while its earlier images come out byte for byte the same.
  const source = inline("image/png", photoPng(2400, 700));
  const first = await downscale(source);
  (globalThis as Record<symbol, unknown>)[Symbol.for("opencode-improved.media.downscale.v1")] =
    undefined;
  expect(await downscale(source)).toEqual(first);
});

test("a large transparent PNG stays a PNG", async () => {
  const result = await downscale(inline("image/png", noisePng(1800, 400)));
  expect(result.mime).toBe("image/png");
  expect(await size(result.base64)).toMatchObject({ width: MAX_EDGE });
});

test("a JPEG within MAX_EDGE is sent as it is", async () => {
  const jpeg = await new Bun.Image(screenshotPng(800, 400)).jpeg({ quality: 95 }).bytes();
  const source = inline("image/jpeg", jpeg);
  expect(await downscale(source)).toBe(source);
});

test("a change is made only when it is smaller or resized", async () => {
  const source = inline("image/png", noisePng(300, 200));
  expect(await downscale(source)).toBe(source);
  for (const image of [
    { mime: "image/gif", base64: "R0lGODlhAQABAAAAACw=" },
    { mime: "image/png", base64: "bm90IGFuIGltYWdl" },
  ])
    expect(await downscale(image)).toBe(image);
});

test("neither edge ends up over MAX_EDGE, whichever way the rounding goes", async () => {
  // 667x2001 scales to 522.7 x 1568: the width rounds up and drags the height to 1569.
  const result = await downscale(inline("image/png", photoPng(667, 2001)));
  const { width, height } = await size(result.base64);
  expect(Math.max(width, height)).toBe(MAX_EDGE);
});

test("an image with more than MAX_PIXELS pixels is not decoded", async () => {
  const source = inline("image/png", flatPng(5000, MAX_PIXELS / 5000 + 1));
  expect(await downscale(source)).toBe(source);
});
