// A valid PNG of any size, for tests and probes that need a real image over the inline limit: an RGB
// gradient with noise, in uncompressed (stored) deflate blocks, so its size is about 3 * width * height.
import { encode } from "fast-png";

export function makePng(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 3);
  let seed = 12345;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const at = (y * width + x) * 3;
      data[at] = (x * 255) / width + (seed & 15);
      data[at + 1] = (y * 255) / height + ((seed >> 4) & 15);
      data[at + 2] = 160 + ((seed >> 8) & 31);
    }
  }
  return encode({ width, height, data, depth: 8, channels: 3 }, { zlib: { level: 0 } });
}
