// Where a sheet's backdrop starts and ends in a screenshot. `app.layout` reports a sheet's bounds where layout placed
// them, not where the sheet is drawn, so the sheet-root tests read the drawn pixels: they decode one row of the PNG
// `app.screenshot` returns (an 8-bit RGB or RGBA, non-interlaced one, as NSH writes) and compare it with the same
// row before the sheet opened.

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DISTANCE_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface Huffman {
  count: number[];
  symbol: number[];
}

function huffman(lengths: number[]): Huffman {
  const count = new Array<number>(16).fill(0);
  for (const length of lengths) count[length]!++;
  const offset = new Array<number>(16).fill(0);
  for (let length = 1; length < 15; length++) offset[length + 1] = offset[length]! + count[length]!;
  const symbol = new Array<number>(lengths.length).fill(0);
  lengths.forEach((length, index) => {
    if (length !== 0) symbol[offset[length]!++] = index;
  });
  count[0] = 0;
  return { count, symbol };
}

/** The first `limit` bytes of a raw deflate stream starting at `start`. */
function inflate(src: Uint8Array, start: number, limit: number): Uint8Array {
  const out = new Uint8Array(limit);
  let pos = start;
  let produced = 0;
  let bitBuffer = 0;
  let bitCount = 0;
  const bits = (need: number): number => {
    while (bitCount < need) {
      bitBuffer |= (src[pos++] ?? 0) << bitCount;
      bitCount += 8;
    }
    const value = bitBuffer & ((1 << need) - 1);
    bitBuffer >>>= need;
    bitCount -= need;
    return value;
  };
  const decode = (table: Huffman): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let length = 1; length <= 15; length++) {
      code |= bits(1);
      const count = table.count[length]!;
      if (code - count < first) return table.symbol[index + (code - first)]!;
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new Error("bad Huffman code in the screenshot");
  };
  const fixedLengths = new Array<number>(288).fill(8).fill(9, 144, 256).fill(7, 256, 280);
  const fixedLiterals = huffman(fixedLengths);
  const fixedDistances = huffman(new Array<number>(30).fill(5));
  let last = false;
  while (!last && produced < limit) {
    last = bits(1) === 1;
    const type = bits(2);
    if (type === 0) {
      bitBuffer = 0;
      bitCount = 0;
      const length = src[pos]! | (src[pos + 1]! << 8);
      pos += 4;
      for (let i = 0; i < length && produced < limit; i++) out[produced++] = src[pos + i]!;
      pos += length;
      continue;
    }
    let literals = fixedLiterals;
    let distances = fixedDistances;
    if (type === 2) {
      const literalCount = bits(5) + 257;
      const distanceCount = bits(5) + 1;
      const codeCount = bits(4) + 4;
      const codeLengths = new Array<number>(19).fill(0);
      for (let i = 0; i < codeCount; i++) codeLengths[CODE_LENGTH_ORDER[i]!] = bits(3);
      const codes = huffman(codeLengths);
      const lengths: number[] = [];
      while (lengths.length < literalCount + distanceCount) {
        const symbol = decode(codes);
        if (symbol < 16) lengths.push(symbol);
        else if (symbol === 16) lengths.push(...new Array<number>(3 + bits(2)).fill(lengths[lengths.length - 1]!));
        else if (symbol === 17) lengths.push(...new Array<number>(3 + bits(3)).fill(0));
        else lengths.push(...new Array<number>(11 + bits(7)).fill(0));
      }
      literals = huffman(lengths.slice(0, literalCount));
      distances = huffman(lengths.slice(literalCount, literalCount + distanceCount));
    } else if (type !== 1) {
      throw new Error("bad deflate block in the screenshot");
    }
    for (;;) {
      const symbol = decode(literals);
      if (symbol === 256) break;
      if (symbol < 256) {
        if (produced >= limit) return out;
        out[produced++] = symbol;
        continue;
      }
      const length = LENGTH_BASE[symbol - 257]! + bits(LENGTH_EXTRA[symbol - 257]!);
      const distanceSymbol = decode(distances);
      const distance = DISTANCE_BASE[distanceSymbol]! + bits(DISTANCE_EXTRA[distanceSymbol]!);
      for (let i = 0; i < length; i++) {
        if (produced >= limit) return out;
        out[produced] = out[produced - distance]!;
        produced++;
      }
    }
  }
  return out;
}

/** The brightness (0-255) of every pixel in row `y` of a PNG, and the PNG's width in pixels. */
export function pngRowLuma(png: Uint8Array, y: number): { width: number; luma: number[] } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let width = 0;
  let height = 0;
  let channels = 0;
  const parts: Uint8Array[] = [];
  for (let at = 8; at + 8 <= png.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(png[at + 4]!, png[at + 5]!, png[at + 6]!, png[at + 7]!);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      const depth = png[at + 16]!;
      const color = png[at + 17]!;
      const interlace = png[at + 20]!;
      channels = color === 2 ? 3 : color === 6 ? 4 : 0;
      if (depth !== 8 || channels === 0 || interlace !== 0) throw new Error(`screenshot PNG is not 8-bit RGB(A): depth ${depth} color ${color} interlace ${interlace}`);
    } else if (type === "IDAT") parts.push(body);
    else if (type === "IEND") break;
    at += 12 + length;
  }
  if (y >= height) throw new Error(`row ${y} is outside the ${height}-row screenshot`);
  const compressed = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let filled = 0;
  for (const part of parts) {
    compressed.set(part, filled);
    filled += part.length;
  }
  const stride = width * channels;
  const raw = inflate(compressed, 2, (y + 1) * (stride + 1));
  let previous = new Uint8Array(stride);
  let row = new Uint8Array(stride);
  for (let r = 0; r <= y; r++) {
    const filter = raw[r * (stride + 1)]!;
    const base = r * (stride + 1) + 1;
    row = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const x = raw[base + i]!;
      const left = i >= channels ? row[i - channels]! : 0;
      const up = previous[i]!;
      const upLeft = i >= channels ? previous[i - channels]! : 0;
      let value = x;
      if (filter === 1) value = x + left;
      else if (filter === 2) value = x + up;
      else if (filter === 3) value = x + ((left + up) >> 1);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value = x + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
      }
      row[i] = value & 255;
    }
    previous = row;
  }
  const luma: number[] = [];
  for (let x = 0; x < width; x++) luma.push((row[x * channels]! + row[x * channels + 1]! + row[x * channels + 2]!) / 3);
  return { width, luma };
}

/**
 * Where the backdrop that came with `after` (a screenshot with the sheet open) starts and ends on the row `rowDp`
 * points down a window `widthDp` wide, in dp: the first and last pixel that is darker by a fifth or more than it
 * was in `before` (the same screen without it; black stays black). Null when no pixel of the row dimmed. A sheet
 * that covers the window dims from 0 to the window's width.
 */
export function backdropSpan(before: Uint8Array, after: Uint8Array, rowDp: number, widthDp: number): { left: number; right: number } | null {
  const scale = new DataView(before.buffer, before.byteOffset, before.byteLength).getUint32(16) / widthDp;
  const y = Math.round(rowDp * scale);
  const a = pngRowLuma(before, y);
  const b = pngRowLuma(after, y);
  let left = -1;
  let right = -1;
  for (let x = 0; x < a.width; x++) {
    if (a.luma[x]! >= 12 && b.luma[x]! <= a.luma[x]! * 0.8) {
      if (left < 0) left = x;
      right = x;
    }
  }
  return left < 0 ? null : { left: Math.round((left / scale) * 10) / 10, right: Math.round(((right + 1) / scale) * 10) / 10 };
}
