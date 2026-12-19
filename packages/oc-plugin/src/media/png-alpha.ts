import { inflateSync } from "node:zlib";

const SAMPLES = 64;
const OPAQUE = 250;
const SHARE = 0.05;
/** The most scanline bytes this reads: 24 megapixels of 8-bit RGBA, with filter bytes. */
const MAX_RAW = 24_000_000 * 4 + 24_000;

interface Header {
  width: number;
  height: number;
  depth: number;
  color: number;
  interlace: number;
  trns: boolean;
  idat: Uint8Array[];
}

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function readChunks(png: Uint8Array): Header | undefined {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (png.length < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a)
    return undefined;
  const header: Header = {
    width: 0,
    height: 0,
    depth: 0,
    color: -1,
    interlace: 0,
    trns: false,
    idat: [],
  };
  for (let offset = 8; offset + 12 <= png.length;) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8));
    if (type === "IEND") break;
    if (type === "IHDR") {
      header.width = view.getUint32(offset + 8);
      header.height = view.getUint32(offset + 12);
      header.depth = png[offset + 16]!;
      header.color = png[offset + 17]!;
      header.interlace = png[offset + 20]!;
    }
    if (type === "tRNS") header.trns = true;
    if (type === "IDAT") header.idat.push(png.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  return header;
}

/** Reverses one row's filter into `current`; false for an unknown filter type. */
function unfilter(
  filter: number,
  row: Uint8Array,
  current: Uint8Array,
  previous: Uint8Array,
  bpp: number,
) {
  if (filter > 4) return false;
  for (let i = 0; i < row.length; i++) {
    const left = i >= bpp ? current[i - bpp] : 0;
    const up = previous[i];
    let predicted = 0;
    if (filter === 1) predicted = left;
    else if (filter === 2) predicted = up;
    else if (filter === 3) predicted = (left + up) >> 1;
    else if (filter === 4) predicted = paeth(left, up, i >= bpp ? previous[i - bpp] : 0);
    current[i] = row[i] + predicted;
  }
  return true;
}

/** Share of a SAMPLES x SAMPLES grid of 8- or 16-bit gray-alpha or RGBA pixels below OPAQUE. */
function transparentShare(header: Header, raw: Uint8Array): number | undefined {
  const { width, height } = header;
  const bytes = header.depth / 8;
  const bpp = (header.color === 6 ? 4 : 2) * bytes;
  const alpha = bpp - bytes;
  const stride = width * bpp;
  if (raw.length < (stride + 1) * height) return undefined;
  const columns = Math.min(SAMPLES, width);
  const rows = Math.min(SAMPLES, height);
  let previous = new Uint8Array(stride);
  let current = new Uint8Array(stride);
  let transparent = 0;
  let sample = 0;
  for (let y = 0; y < height && sample < rows; y++) {
    const start = y * (stride + 1);
    if (!unfilter(raw[start], raw.subarray(start + 1, start + 1 + stride), current, previous, bpp))
      return undefined;
    if (y === Math.floor(((sample + 0.5) * height) / rows)) {
      for (let column = 0; column < columns; column++) {
        const x = Math.floor(((column + 0.5) * width) / columns);
        if (current[x * bpp + alpha] < OPAQUE) transparent++;
      }
      sample++;
    }
    [previous, current] = [current, previous];
  }
  return transparent / (columns * rows);
}

/**
 * Whether a JPEG would lose this PNG's transparency: more than 5% of a 64x64 pixel sample below
 * alpha 250, the rule OpenCode's own resizer uses. Layouts this does not decode (interlaced,
 * low bit depths with alpha, broken data) and any tRNS chunk count as transparent.
 */
export function pngHasTransparency(png: Uint8Array): boolean {
  const header = readChunks(png);
  if (!header || header.trns) return true;
  if (header.color === 0 || header.color === 2 || header.color === 3) return false;
  if (header.color !== 4 && header.color !== 6) return true;
  if (header.interlace !== 0 || (header.depth !== 8 && header.depth !== 16)) return true;
  if (header.width === 0 || header.height === 0) return true;
  let raw: Uint8Array;
  try {
    // Exactly the scanlines the header describes; anything more is not an image to read.
    const bpp = (header.color === 6 ? 4 : 2) * (header.depth / 8);
    const expected = (header.width * bpp + 1) * header.height;
    if (!Number.isSafeInteger(expected) || expected > MAX_RAW) return true;
    raw = inflateSync(Buffer.concat(header.idat), { maxOutputLength: expected });
  } catch {
    return true;
  }
  const share = transparentShare(header, raw);
  return share === undefined || share > SHARE;
}
