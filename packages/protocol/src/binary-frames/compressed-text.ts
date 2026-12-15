/**
 * Daemon text sent as compressed binary frames to a client whose hello lists `deflate` in
 * `compression`. One frame carries one text message:
 *
 * - byte 0: `COMPRESSED_TEXT_OPCODE`;
 * - bytes 1-4: the text's UTF-8 length, big-endian;
 * - bytes 5-8: its Adler-32, big-endian;
 * - then raw DEFLATE blocks (RFC 1951) that end in a sync flush, without the flush's last four
 *   bytes, `SYNC_FLUSH_TAIL`.
 *
 * The blocks may refer back into the last 32 KiB of text the socket sent before, so a socket's
 * frames, each followed by `SYNC_FLUSH_TAIL`, read as one continuous DEFLATE stream. Web and desktop
 * feed them to one `DecompressionStream` (`compressed-text-stream.ts`); native apps inflate each
 * against a `TextFrameWindow` (`compressed-text-codec.ts`) with their native inflater. A frame the
 * client cannot read leaves its window
 * behind for good, so the client drops the socket and reconnects; a new socket starts a new stream.
 * The readers live apart from these constants so that each bundle carries only its own.
 */
export const COMPRESSED_TEXT_OPCODE = 0x20;
export const TEXT_COMPRESSION_ENCODING = "deflate";
export const TEXT_COMPRESSION_WINDOW_BYTES = 32 * 1024;
export const COMPRESSED_TEXT_HEADER_BYTES = 9;
export const SYNC_FLUSH_TAIL: readonly number[] = [0x00, 0x00, 0xff, 0xff];
/** DEFLATE writes at most 258 bytes for two bits of input. */
const MAX_DEFLATE_EXPANSION = 1032;

export class InflateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InflateError";
  }
}

export interface CompressedTextHeader {
  /** The text's UTF-8 length. */
  length: number;
  checksum: number;
}

export function readCompressedTextHeader(
  frame: Uint8Array,
  maxLength: number,
): CompressedTextHeader {
  if (frame.length < COMPRESSED_TEXT_HEADER_BYTES || frame[0] !== COMPRESSED_TEXT_OPCODE)
    throw new InflateError("Not a compressed text frame");
  const length = readUint32(frame, 1);
  if (length > maxLength) throw new InflateError("Compressed text frame is too large");
  // A corrupt header could otherwise make a reader allocate its length before reading any text.
  const blocks = frame.length - COMPRESSED_TEXT_HEADER_BYTES + SYNC_FLUSH_TAIL.length;
  if (length > blocks * MAX_DEFLATE_EXPANSION)
    throw new InflateError("Compressed text frame claims more text than its blocks can hold");
  return { length, checksum: readUint32(frame, 5) };
}

/** The frame's DEFLATE blocks with the sync flush tail put back. */
export function compressedTextBlocks(frame: Uint8Array): Uint8Array<ArrayBuffer> {
  const blocks = new Uint8Array(frame.length - COMPRESSED_TEXT_HEADER_BYTES + 4);
  blocks.set(frame.subarray(COMPRESSED_TEXT_HEADER_BYTES), 0);
  blocks.set(SYNC_FLUSH_TAIL, blocks.length - 4);
  return blocks;
}

function readUint32(bytes: Uint8Array, at: number): number {
  return (
    ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0
  );
}

export function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  // Sums stay exact doubles well past 64 KiB between reductions.
  for (let start = 0; start < bytes.length; start += 65536) {
    const end = Math.min(start + 65536, bytes.length);
    for (let i = start; i < end; i++) {
      a += bytes[i]!;
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return b * 65536 + a;
}
