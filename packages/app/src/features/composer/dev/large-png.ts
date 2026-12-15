// A valid PNG of any size, for tests and probes that need a real image over the inline limit: an RGB
// gradient with noise, in uncompressed (stored) deflate blocks, so its size is about 3 * width * height.
const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) crc = CRC[(crc ^ bytes[i]!) & 255]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]!) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

export function makePng(width: number, height: number): Uint8Array {
  const raw = new Uint8Array((width * 3 + 1) * height);
  let seed = 12345;
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const at = row + 1 + x * 3;
      raw[at] = (x * 255) / width + (seed & 15);
      raw[at + 1] = (y * 255) / height + ((seed >> 4) & 15);
      raw[at + 2] = 160 + ((seed >> 8) & 31);
    }
  }
  const blocks: Uint8Array[] = [];
  for (let at = 0; at < raw.length; at += 65535) {
    const part = raw.subarray(at, Math.min(raw.length, at + 65535));
    const header = new Uint8Array(5);
    header[0] = at + part.length >= raw.length ? 1 : 0;
    header[1] = part.length & 255;
    header[2] = part.length >> 8;
    header[3] = ~part.length & 255;
    header[4] = (~part.length >> 8) & 255;
    blocks.push(header, part);
  }
  const zlib = new Uint8Array(2 + blocks.reduce((total, block) => total + block.length, 0) + 4);
  zlib[0] = 0x78;
  zlib[1] = 0x01;
  let at = 2;
  for (const block of blocks) {
    zlib.set(block, at);
    at += block.length;
  }
  new DataView(zlib.buffer).setUint32(at, adler32(raw));
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  head[8] = 8;
  head[9] = 2;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", zlib), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
