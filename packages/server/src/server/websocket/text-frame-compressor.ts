import { constants, deflateRawSync } from "node:zlib";
import {
  adler32,
  COMPRESSED_TEXT_HEADER_BYTES,
  COMPRESSED_TEXT_OPCODE,
  SYNC_FLUSH_TAIL,
} from "@hoorse/protocol/binary-frames/compressed-text";
import { TextFrameWindow } from "@hoorse/protocol/binary-frames/compressed-text-codec";

/**
 * How much of the window a frame may refer back into. zlib indexes all of it on every call, which
 * is most of what a small frame costs; half the window takes a quarter off the daemon's streaming
 * work for a few percent more bytes. A reader holding the whole window reads either.
 */
const DICTIONARY_BYTES = 16 * 1024;

/**
 * One socket's compressed text frames (`compressed-text.ts`). Each frame is compressed on its own
 * over the window as a preset dictionary, which reads exactly like one continuous stream but keeps
 * a send synchronous and holds only the window (a 64 KiB buffer) per socket; zlib's state lives for
 * the call.
 */
export class TextFrameCompressor {
  private readonly window = new TextFrameWindow();

  encode(text: string): Buffer {
    const bytes = Buffer.from(text, "utf8");
    const dictionary = this.window.dictionary().subarray(-DICTIONARY_BYTES);
    const packed = deflateRawSync(bytes, {
      finishFlush: constants.Z_SYNC_FLUSH,
      ...(dictionary.length > 0 ? { dictionary } : {}),
    });
    const blocks = packed.length - SYNC_FLUSH_TAIL.length;
    if (blocks < 1 || SYNC_FLUSH_TAIL.some((byte, i) => packed[blocks + i] !== byte))
      throw new Error("Compressed text did not end in a sync flush");
    const frame = Buffer.allocUnsafe(COMPRESSED_TEXT_HEADER_BYTES + blocks);
    frame[0] = COMPRESSED_TEXT_OPCODE;
    frame.writeUInt32BE(bytes.length, 1);
    frame.writeUInt32BE(adler32(bytes), 5);
    packed.copy(frame, COMPRESSED_TEXT_HEADER_BYTES, 0, blocks);
    this.window.append(bytes);
    return frame;
  }
}
