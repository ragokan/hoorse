import { MAX_WEBSOCKET_MESSAGE_BYTES } from "../websocket-message-limit.js";
import {
  adler32,
  compressedTextBlocks,
  InflateError,
  readCompressedTextHeader,
} from "./compressed-text.js";

/** A frame whose output stops short would otherwise wait for output that never comes. */
const READ_DEADLINE_MS = 10_000;

/**
 * Reads one socket's compressed text frames in order with the runtime's native inflater: the
 * frames form one DEFLATE stream (`compressed-text.ts`), so one `DecompressionStream` reads them
 * all. After a failure it refuses every frame.
 */
export class TextFrameStreamReader {
  private readonly stream = new DecompressionStream("deflate-raw");
  private readonly writer = this.stream.writable.getWriter();
  private readonly reader = this.stream.readable.getReader();
  private readonly decoder = new TextDecoder();
  private queue: Promise<unknown> = Promise.resolve();
  private failure: InflateError | null = null;

  constructor(private readonly deadlineMs = READ_DEADLINE_MS) {}

  read(frame: Uint8Array): Promise<string> {
    // One frame at a time: a frame's output must end before the next frame's input goes in.
    const text = this.queue.then(() => this.readNext(frame));
    // The caller gets the failure from `text`; the queue only orders the next read after it.
    this.queue = text.catch(() => undefined);
    return text;
  }

  private async readNext(frame: Uint8Array): Promise<string> {
    if (this.failure) throw this.failure;
    try {
      const { length, checksum } = readCompressedTextHeader(frame, MAX_WEBSOCKET_MESSAGE_BYTES);
      // Errors also fail the readable side, where the read below reports them.
      this.writer.write(compressedTextBlocks(frame)).catch(() => undefined);
      const text = new Uint8Array(length);
      let filled = 0;
      while (filled < length) {
        const value = await this.nextChunk();
        if (filled + value.length > length)
          throw new InflateError("Compressed text length mismatch");
        text.set(value, filled);
        filled += value.length;
      }
      if (adler32(text) !== checksum) throw new InflateError("Compressed text checksum mismatch");
      return this.decoder.decode(text);
    } catch (error) {
      this.failure =
        error instanceof InflateError
          ? error
          : new InflateError(`Unreadable compressed text: ${String(error)}`);
      // Releases the inflater; the stream has failed already, or this reader drops it now.
      this.writer.abort().catch(() => undefined);
      throw this.failure;
    }
  }

  private async nextChunk(): Promise<Uint8Array> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new InflateError("Compressed text frame ended short")),
        this.deadlineMs,
      );
    });
    try {
      const result = await Promise.race([this.reader.read(), deadline]);
      if (result.done) throw new InflateError("Compressed text stream ended");
      return result.value;
    } finally {
      clearTimeout(timer);
    }
  }
}
