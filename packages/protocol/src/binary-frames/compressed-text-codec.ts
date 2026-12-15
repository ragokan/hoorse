import { MAX_WEBSOCKET_MESSAGE_BYTES } from "../websocket-message-limit.js";
import {
  adler32,
  compressedTextBlocks,
  InflateError,
  readCompressedTextHeader,
  TEXT_COMPRESSION_WINDOW_BYTES,
} from "./compressed-text.js";
import { inflateRaw } from "./inflate-raw.js";

/** The last `TEXT_COMPRESSION_WINDOW_BYTES` of the text a socket compressed, oldest first. */
export class TextFrameWindow {
  // Allocated on first use, so a socket that never compresses holds no buffer.
  private bytes = new Uint8Array(0);
  private length = 0;

  dictionary(): Uint8Array {
    return this.bytes.subarray(
      Math.max(0, this.length - TEXT_COMPRESSION_WINDOW_BYTES),
      this.length,
    );
  }

  append(text: Uint8Array): void {
    const size = TEXT_COMPRESSION_WINDOW_BYTES;
    if (this.bytes.length === 0) this.bytes = new Uint8Array(2 * size);
    if (text.length >= size) {
      this.bytes.set(text.subarray(text.length - size), 0);
      this.length = size;
      return;
    }
    if (this.length + text.length > this.bytes.length) {
      this.bytes.copyWithin(0, this.length - size, this.length);
      this.length = size;
    }
    this.bytes.set(text, this.length);
    this.length += text.length;
  }
}

/**
 * Reads one socket's compressed text frames in order on the JS thread, for native apps: Hermes has
 * no inflate of its own. After a failure it refuses every frame.
 */
export class TextFrameInflater {
  private readonly window = new TextFrameWindow();
  private failed = false;

  /**
   * Returns the frame's text as UTF-8; the caller decodes it, since Hermes's `TextDecoder` is a slow
   * polyfill. Throws `InflateError` for a frame it cannot read.
   */
  inflate(frame: Uint8Array): Uint8Array {
    if (this.failed) throw new InflateError("An earlier frame on this socket failed");
    try {
      const { length, checksum } = readCompressedTextHeader(frame, MAX_WEBSOCKET_MESSAGE_BYTES);
      const text = inflateRaw(compressedTextBlocks(frame), this.window.dictionary(), length);
      if (text.length !== length) throw new InflateError("Compressed text length mismatch");
      if (adler32(text) !== checksum) throw new InflateError("Compressed text checksum mismatch");
      this.window.append(text);
      return text;
    } catch (error) {
      this.failed = true;
      throw error instanceof InflateError ? error : new InflateError(String(error));
    }
  }
}
