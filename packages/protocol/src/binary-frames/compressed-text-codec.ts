import { TEXT_COMPRESSION_WINDOW_BYTES } from "./compressed-text.js";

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
