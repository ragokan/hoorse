// Compressed text frames (protocol binary-frames/compressed-text.ts): a host that offers
// them deflates large text frames, and a client that asks reads them back with its
// `createTextFrameReader`. NSH's QuickJS has no DecompressionStream, and inflating on the JS thread took
// about 35 ms per 2,048-event reconnect replay on the Android emulator (the checksum alone, a third of it), so the
// `hoorse-crypto` nshm inflates each frame and checks its length and Adler-32. Without it (the web) there is no
// reader, so the hello doesn't offer `deflate` and the daemon sends plain text.
import type { TextFrameReader } from "../client/daemon-client";
import { compressedTextBlocks, InflateError, readCompressedTextHeader } from "@hoorse/protocol/binary-frames/compressed-text";
import { TextFrameWindow } from "@hoorse/protocol/binary-frames/compressed-text-codec";
import { MAX_WEBSOCKET_MESSAGE_BYTES } from "@hoorse/protocol/websocket-message-limit";
import type { NativeTextFrames } from "../native/native-modules";

const decoder = new TextDecoder();
let native: NativeTextFrames | null = null;

/** App.tsx hands over the native module at launch (`loadNativeModules().textFrames`); `null` takes it back. */
export function useNativeTextFrames(module: NativeTextFrames | null): void {
  native = module;
}

/** One reader per connection: the frames of a connection share one deflate window. */
function nativeReader(module: NativeTextFrames): TextFrameReader {
  const window = new TextFrameWindow();
  let failed = false;
  return {
    read(frame) {
      if (failed) throw new InflateError("An earlier frame on this socket failed");
      try {
        const { length, checksum } = readCompressedTextHeader(frame, MAX_WEBSOCKET_MESSAGE_BYTES);
        const text = module.inflateText(compressedTextBlocks(frame), window.dictionary(), length, checksum);
        window.append(text);
        return decoder.decode(text);
      } catch (error) {
        failed = true;
        throw error instanceof InflateError ? error : new InflateError(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

/** What a connection passes as `createTextFrameReader`: undefined without the native module. */
export function textFrameReaders(): (() => TextFrameReader) | undefined {
  const module = native;
  return module ? () => nativeReader(module) : undefined;
}
