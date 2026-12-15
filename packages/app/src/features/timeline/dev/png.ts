// Synthetic PNGs for the timeline's test fixtures (tool screenshots), and a reader of screenshots, for tests that
// check what a real platform drew.
import { encode } from "fast-png";
import { inflateSync } from "zlib";

/** A width × height PNG whose pixels `paint` gives (0–255 RGB), base64. */
function syntheticPng(width: number, height: number, paint: (x: number, y: number) => [number, number, number]): string {
  const data = new Uint8Array(width * height * 3);
  let at = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x, y);
      data[at++] = r;
      data[at++] = g;
      data[at++] = b;
    }
  }
  return Buffer.from(encode({ width, height, data, depth: 8, channels: 3 })).toString("base64");
}

/** A diagonal two-color gradient with a few bars (a dashboard-ish shot). */
export function gradientPng(width: number, height: number, from: [number, number, number], to: [number, number, number]): string {
  return syntheticPng(width, height, (x, y) => {
    const t = (x / width + y / height) / 2;
    const bar = y > height * 0.55 && Math.floor(x / (width / 8)) % 2 === 0 && y > height * (0.9 - ((Math.floor(x / (width / 8)) * 7) % 5) * 0.08);
    const mix = (i: number) => Math.round(from[i]! + (to[i]! - from[i]!) * t);
    return bar ? [240, 240, 245] : [mix(0), mix(1), mix(2)];
  });
}

/** A PNG's pixels (8-bit RGB or RGBA, not interlaced, as screenshots are), row after row: the decoded part's. */
export interface Pixels {
  width: number;
  height: number;
  channels: number;
  data: Uint8Array;
}

/**
 * Decodes a screenshot (`app.screenshot()`), for tests that check what a real platform drew: only its top left
 * `within` (pixels; each row's filter looks only left and up), as the whole of a window's takes JS seconds.
 */
export function readPng(bytes: Uint8Array, within?: { width: number; height: number }): Pixels {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let channels = 0;
  const parts: Uint8Array[] = [];
  for (let at = 8; at + 8 <= bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      const [depth, color, , , interlace] = bytes.subarray(at + 16, at + 21);
      if (depth !== 8 || (color !== 2 && color !== 6) || interlace !== 0) throw new Error(`readPng: an unsupported PNG (depth ${depth}, color ${color}, interlace ${interlace})`);
      channels = color === 6 ? 4 : 3;
    } else if (type === "IDAT") parts.push(bytes.subarray(at + 8, at + 8 + length));
    else if (type === "IEND") break;
    at += 12 + length;
  }
  const deflated = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (deflated.set(p, at), at + p.length), 0);
  const raw = new Uint8Array(inflateSync(deflated));
  const rowBytes = width * channels;
  const [shownWidth, shownHeight] = [Math.min(width, within?.width ?? width), Math.min(height, within?.height ?? height)];
  const stride = shownWidth * channels;
  const data = new Uint8Array(shownHeight * stride);
  for (let y = 0; y < shownHeight; y++) {
    const filter = raw[y * (rowBytes + 1)]!;
    const line = y * (rowBytes + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const a = x >= channels ? data[i - channels]! : 0;
      const b = y > 0 ? data[i - stride]! : 0;
      const c = x >= channels && y > 0 ? data[i - stride - channels]! : 0;
      let predicted = 0;
      if (filter === 1) predicted = a;
      else if (filter === 2) predicted = b;
      else if (filter === 3) predicted = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      data[i] = (raw[line + x]! + predicted) & 0xff;
    }
  }
  return { width: shownWidth, height: shownHeight, channels, data };
}

/** A PNG's size in pixels, from its header. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}