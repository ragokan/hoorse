/**
 * Server-Sent Events frame reading, shared by every plugin-side consumer of an event stream.
 * eventsource-parser does the framing; this knows neither the payload, the transport nor what a
 * limit breach means to the caller.
 */
import { createParser } from "eventsource-parser";

/**
 * An incremental reader for one stream. `push` takes the next chunk and yields the data of every
 * event it completes, and `""` for every comment or heartbeat, one at a time. A stream that ends
 * inside an event drops it.
 *
 * `limit` bounds one event's data and the buffered remainder alike, in characters: an event that
 * could never fit makes `push` throw `tooLarge()`, after yielding the frames before it, rather than
 * grow memory until it does.
 */
export function sseReader(limit: number, tooLarge: () => Error) {
  const decoder = new TextDecoder();
  const frames: string[] = [];
  let overflow = false;
  const frame = (data: string) => {
    if (!overflow) frames.push(data);
  };
  const parser = createParser({
    maxBufferSize: limit,
    // A single-line event arriving whole is dispatched without being buffered, so bound it here.
    onEvent: ({ data }) => (data.length > limit ? (overflow = true) : frame(data)),
    onComment: () => frame(""),
    onError: ({ type }) => {
      if (type === "max-buffer-size-exceeded") overflow = true;
    },
  });
  return {
    *push(chunk: Uint8Array | string): Generator<string, void, void> {
      parser.feed(typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true }));
      yield* frames.splice(0);
      if (overflow) throw tooLarge();
    },
  };
}
