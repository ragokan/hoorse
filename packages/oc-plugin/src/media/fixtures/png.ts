import { deflateSync } from "node:zlib";

function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, Bun.hash.crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** An 8-bit RGBA PNG, one filter byte per row (Sub on odd rows). */
function encodePng(
  width: number,
  height: number,
  pixel: (x: number, y: number) => readonly [number, number, number, number],
) {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    const filter = y % 2;
    raw[row] = filter;
    for (let x = 0; x < width; x++) {
      const value = pixel(x, y);
      for (let c = 0; c < 4; c++) {
        const left = x > 0 ? pixel(x - 1, y)[c] : 0;
        raw[row + 1 + x * 4 + c] = filter === 1 ? (value[c] - left) & 0xff : value[c];
      }
    }
  }
  return pngFromRaw(width, height, raw);
}

/** An 8-bit RGBA PNG whose header says width x height and whose scanlines are `raw`, as given. */
function pngFromRaw(width: number, height: number, raw: Uint8Array) {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8);
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [
    signature,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array()),
  ];
  return Buffer.concat(parts);
}

/** A screenshot-like opaque image: light background, dark "text" runs, a coloured bar. */
export function screenshotPng(width: number, height: number, seed = 1) {
  return encodePng(width, height, (x, y) => {
    if (y < 24) return [40, 90 + (seed % 50), 200, 255];
    const line = Math.floor(y / 18);
    const glyph = ((x >> 3) * 31 + line * 17 + seed * 13) % 7;
    const ink = y % 18 > 3 && y % 18 < 14 && glyph < 4 && (x >> 2) % 3 !== 0;
    return ink ? [30, 30, 30, 255] : [248, 248, 246, 255];
  });
}

/** Seeded noise with varying transparency: barely compresses, and stays PNG through any resizer. */
export function noisePng(width: number, height: number, seed = 1) {
  const value = (x: number, y: number, channel: number) => {
    let h = Math.imul(
      (x * 73856093) ^ (y * 19349663) ^ (channel * 83492791) ^ (seed * 2654435761),
      0x9e3779b1,
    );
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    return (h ^ (h >>> 13)) & 0xff;
  };
  return encodePng(width, height, (x, y) => [
    value(x, y, 0),
    value(x, y, 1),
    value(x, y, 2),
    value(x, y, 3),
  ]);
}

/** Opaque gradients with grain, like a rendered page or a photo: JPEG beats PNG on it. */
export function photoPng(width: number, height: number, seed = 1) {
  const channel = (value: number) => Math.min(255, Math.round(value));
  return encodePng(width, height, (x, y) => {
    const grain = Math.imul((x * 2246822519) ^ (y * 3266489917) ^ seed, 0x9e3779b1) >>> 28;
    return [
      channel((x * 255) / width + grain),
      channel((y * 255) / height + grain),
      channel(((x + y + seed * 40) % 256) / 2 + grain),
      255,
    ];
  });
}
