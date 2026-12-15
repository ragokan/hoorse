// Project icon checks and the URL import (projects/icon-validation.ts, import-project-icon.ts and
// import-project-icon.test.ts), over Uint8Array bytes and a stub fetch.
import { expect, test } from "nsh/test";
import { MAX_ICON_BYTES, detectIconMimeType, importProjectIconFromUrl, validateProjectIcon, type IconResponse } from "./project-icon";

// The source test's 32×32 PNG.
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAQElEQVR4nO2XsREAMAiE2H+O3xO3SBoKe+/UF3D4s6gBG8FaQjpDCyKL4vWM6B0bkBiSLSglLDcxMTVbcspzPT/SEoiXRWeLmgAAAABJRU5ErkJggg==";
const IMAGE = Uint8Array.from(atob(PNG_BASE64), (char) => char.charCodeAt(0));

function response(body: Uint8Array | string, contentType: string, init: { status?: number; length?: number } = {}): IconResponse {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  const headers: Record<string, string> = { "content-type": contentType };
  if (init.length !== undefined) headers["content-length"] = String(init.length);
  const status = init.status ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    arrayBuffer: async () => bytes.slice().buffer,
  };
}

test("a direct image URL becomes an upload override", async () => {
  const source = await importProjectIconFromUrl("https://example.com/icon.png", async () => response(IMAGE, "image/png"));
  expect(source).toEqual({ override: `data:image/png;base64,${PNG_BASE64}` });
});

test("a website's declared icon is fetched on this device", async () => {
  const requested: string[] = [];
  const source = await importProjectIconFromUrl("https://example.com", async (input) => {
    const url = input.toString();
    requested.push(url);
    if (url === "https://example.com/") return response('<link rel="icon" href="/brand.png">', "text/html");
    return response(IMAGE, "image/png");
  });
  expect(requested).toEqual(["https://example.com/", "https://example.com/brand.png"]);
  expect(source.override.startsWith("data:image/png;base64,")).toBe(true);
});

test("SVG icons are skipped and /favicon.ico is the fallback; the last failure is thrown", async () => {
  const requested: string[] = [];
  const html = '<link rel="icon" type="image/svg+xml" href="/a.svg"><link rel="shortcut icon" href="https://cdn.example.com/b.png">';
  const source = await importProjectIconFromUrl("https://example.com/docs/", async (input) => {
    const url = input.toString();
    requested.push(url);
    if (url === "https://example.com/docs/") return response(html, "text/html; charset=utf-8");
    if (url === "https://cdn.example.com/b.png") return response("", "image/png", { status: 404 });
    return response(IMAGE, "image/x-icon");
  });
  expect(requested).toEqual(["https://example.com/docs/", "https://cdn.example.com/b.png", "https://example.com/favicon.ico"]);
  expect(source.override.startsWith("data:image/png;base64,")).toBe(true);
  await expect(
    importProjectIconFromUrl("https://example.com", async (input) =>
      input.toString() === "https://example.com/" ? response("<html></html>", "text/html") : response("", "image/x-icon", { status: 500 }),
    ),
  ).rejects.toThrow("Download failed (500)");
});

test("only HTTP(S) without credentials is fetched", async () => {
  let fetched = false;
  const fetchIcon = async () => {
    fetched = true;
    return response(IMAGE, "image/png");
  };
  await expect(importProjectIconFromUrl("file:///etc/passwd", fetchIcon)).rejects.toThrow("URL must use HTTP or HTTPS without credentials");
  await expect(importProjectIconFromUrl("https://user:pw@example.com/i.png", fetchIcon)).rejects.toThrow(
    "URL must use HTTP or HTTPS without credentials",
  );
  await expect(importProjectIconFromUrl("not a url", fetchIcon)).rejects.toThrow("Enter a valid website or image URL");
  expect(fetched).toBe(false);
});

test("bytes decide, not the declared type; the size and square limits hold", async () => {
  await expect(importProjectIconFromUrl("https://example.com/icon.png", async () => response("not an image", "image/png"))).rejects.toThrow(
    "Unsupported or invalid icon file",
  );
  const viaIco = await importProjectIconFromUrl("https://example.com/icon.ico", async () => response(IMAGE, "image/x-icon"));
  expect(viaIco.override.startsWith("data:image/png;base64,")).toBe(true);
  const rectangle = IMAGE.slice();
  rectangle.set([0, 0, 0, 16], 20); // height 16
  await expect(importProjectIconFromUrl("https://example.com/icon.png", async () => response(rectangle, "image/png"))).rejects.toThrow(
    "Icon must be a square image up to 1024×1024",
  );
  await expect(
    importProjectIconFromUrl("https://example.com/icon.png", async () => response(new Uint8Array(MAX_ICON_BYTES + 1), "image/png")),
  ).rejects.toThrow("Icon must be 512 KB or smaller");
  await expect(
    importProjectIconFromUrl("https://example.com/icon.png", async () => response(IMAGE, "image/png", { length: MAX_ICON_BYTES + 1 })),
  ).rejects.toThrow("Icon must be 512 KB or smaller");
});

// SOI, an APP0 segment, then a frame header (SOF) of the given marker with 48×48 and three components.
const jpegWith = (marker: number) =>
  new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, marker, 0x00, 0x11, 0x08, 0x00, 0x30, 0x00, 0x30, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

test("validateProjectIcon reads GIF, JPEG, WebP and ICO sizes", () => {
  const gif = new Uint8Array(16);
  gif.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 64, 0, 64, 0]);
  expect(validateProjectIcon(gif).mimeType).toBe("image/gif");
  const wideGif = gif.slice();
  wideGif.set([65, 0], 6);
  expect(() => validateProjectIcon(wideGif)).toThrow("Icon must be a square image up to 1024×1024");
  expect(validateProjectIcon(jpegWith(0xc0)).mimeType).toBe("image/jpeg");
  // WebP lossy (VP8 ): 2048×2048 is over the limit.
  const webp = new Uint8Array(32);
  webp.set([...new TextEncoder().encode("RIFF")], 0);
  webp.set([...new TextEncoder().encode("WEBPVP8 ")], 8);
  webp.set([0x9d, 0x01, 0x2a], 23); // the key-frame start code
  webp.set([0x00, 0x08, 0x00, 0x08], 26);
  expect(detectIconMimeType(webp)).toBe("image/webp");
  expect(() => validateProjectIcon(webp)).toThrow("Icon must be a square image up to 1024×1024");
  webp.set([0x00, 0x02, 0x00, 0x02], 26);
  expect(validateProjectIcon(webp).mimeType).toBe("image/webp");
  // VP8L: 14-bit width-1 and height-1 packed from byte 21.
  const lossless = webp.slice();
  lossless.set([...new TextEncoder().encode("VP8L")], 12);
  lossless[20] = 0x2f; // the VP8L signature
  const bits = 31 | (31 << 14); // 32×32
  lossless.set([bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, (bits >> 24) & 0xff], 21);
  expect(validateProjectIcon(lossless).mimeType).toBe("image/webp");
  const ico = new Uint8Array(22);
  ico.set([0, 0, 1, 0, 1, 0]);
  expect(validateProjectIcon(ico)).toEqual({ data: btoa(String.fromCharCode(...ico)), mimeType: "image/x-icon" });
  expect(() => validateProjectIcon(new Uint8Array(0))).toThrow("Icon must be 512 KB or smaller");
});

test("validateProjectIcon accepts the WebP and JPEG headers a decoder reads", () => {
  // WebP extended (VP8X): the canvas width and height minus one, 24 bits each, from byte 24.
  const extended = new Uint8Array(32);
  extended.set([...new TextEncoder().encode("RIFF")], 0);
  extended.set([...new TextEncoder().encode("WEBPVP8X")], 8);
  extended.set([31, 0, 0, 31, 0, 0], 24); // 32×32
  expect(validateProjectIcon(extended).mimeType).toBe("image/webp");
  // A frame header other than SOF0 to SOF2 (here SOF3).
  expect(validateProjectIcon(jpegWith(0xc3)).mimeType).toBe("image/jpeg");
});

test("validateProjectIcon rejects headers that do not hold together", () => {
  const message = "Icon must be a square image up to 1024×1024";
  // A JPEG cut short: its frame header runs past the end.
  expect(() => validateProjectIcon(jpegWith(0xc0).slice(0, 22))).toThrow(message);
  // A stray byte between JPEG segments.
  const jpeg = jpegWith(0xc0);
  expect(() => validateProjectIcon(new Uint8Array([...jpeg.slice(0, 8), 0x00, ...jpeg.slice(8)]))).toThrow(message);
  // A PNG whose first chunk is not IHDR.
  const noHeader = IMAGE.slice();
  noHeader.set([0x4a, 0x55, 0x4e, 0x4b], 12);
  expect(() => validateProjectIcon(noHeader)).toThrow(message);
  // A lossy WebP without the key-frame start code, and a lossless one without its signature.
  const lossy = new Uint8Array(32);
  lossy.set([...new TextEncoder().encode("RIFF")], 0);
  lossy.set([...new TextEncoder().encode("WEBPVP8 ")], 8);
  lossy.set([0x9d, 0x01, 0x2a, 0x20, 0x00, 0x20, 0x00], 23); // 32×32
  expect(validateProjectIcon(lossy).mimeType).toBe("image/webp");
  lossy.set([0, 0, 0], 23);
  expect(() => validateProjectIcon(lossy)).toThrow(message);
  const lossless = new Uint8Array(32);
  lossless.set([...new TextEncoder().encode("RIFF")], 0);
  lossless.set([...new TextEncoder().encode("WEBPVP8L")], 8);
  lossless.set([0x2f, 31, 0xc0, 0x07, 0x00], 20); // 32×32
  expect(validateProjectIcon(lossless).mimeType).toBe("image/webp");
  lossless[20] = 0;
  expect(() => validateProjectIcon(lossless)).toThrow(message);
});
