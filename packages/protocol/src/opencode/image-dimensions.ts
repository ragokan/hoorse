export interface ImageDimensions {
  width: number;
  height: number;
}

export function imageDimensions(width: unknown, height: unknown): ImageDimensions | undefined {
  if (typeof width !== "number" || typeof height !== "number") return undefined;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0)
    return undefined;
  return { width, height };
}

function jpegDimensions(bytes: DataView): ImageDimensions | undefined {
  if (bytes.getUint16(0) !== 0xffd8) return undefined;
  let offset = 2;
  while (offset + 4 <= bytes.byteLength && bytes.getUint8(offset) === 0xff) {
    const marker = bytes.getUint8(offset + 1);
    if (marker === 0xff) {
      offset++;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return undefined;
    const size = bytes.getUint16(offset + 2);
    if (size < 2 || offset + 2 + size > bytes.byteLength) return undefined;
    const startOfFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (startOfFrame) {
      if (size < 11 || size !== 8 + 3 * bytes.getUint8(offset + 9)) return undefined;
      return imageDimensions(bytes.getUint16(offset + 7), bytes.getUint16(offset + 5));
    }
    offset += 2 + size;
  }
  return undefined;
}

function webpDimensions(bytes: DataView): ImageDimensions | undefined {
  if (
    bytes.byteLength < 30 ||
    bytes.getUint32(0) !== 0x52494646 ||
    bytes.getUint32(8) !== 0x57454250
  )
    return undefined;
  const chunk = bytes.getUint32(12);
  switch (chunk) {
    case 0x56503858: // VP8X: 24-bit canvas minus one.
      return imageDimensions(
        1 + (bytes.getUint32(24, true) & 0xffffff),
        1 + (bytes.getUint32(26, true) >>> 8),
      );
    case 0x5650384c: {
      // VP8L: two packed 14-bit sizes minus one.
      if (bytes.getUint8(20) !== 0x2f) return undefined;
      const packed = bytes.getUint32(21, true);
      return imageDimensions(1 + (packed & 0x3fff), 1 + ((packed >>> 14) & 0x3fff));
    }
    case 0x56503820: // VP8: key-frame header.
      if (
        (bytes.getUint8(20) & 1) !== 0 ||
        bytes.getUint16(23) !== 0x9d01 ||
        bytes.getUint8(25) !== 0x2a
      )
        return undefined;
      return imageDimensions(
        bytes.getUint16(26, true) & 0x3fff,
        bytes.getUint16(28, true) & 0x3fff,
      );
    default:
      return undefined;
  }
}

export function rasterImageDimensions(data: Uint8Array, mime: string): ImageDimensions | undefined {
  if (data.byteLength < 10) return undefined;
  const bytes = new DataView(data.buffer, data.byteOffset, data.byteLength);
  switch (mime) {
    case "image/png":
      if (
        data.length < 24 ||
        bytes.getUint32(0) !== 0x89504e47 ||
        bytes.getUint32(12) !== 0x49484452
      )
        return undefined;
      return imageDimensions(bytes.getUint32(16), bytes.getUint32(20));
    case "image/jpeg":
      return jpegDimensions(bytes);
    case "image/gif":
      if (bytes.getUint32(0) !== 0x47494638 || ![0x3761, 0x3961].includes(bytes.getUint16(4)))
        return undefined;
      return imageDimensions(bytes.getUint16(6, true), bytes.getUint16(8, true));
    case "image/webp":
      return webpDimensions(bytes);
    default:
      return undefined;
  }
}
