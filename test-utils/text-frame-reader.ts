import {
  adler32,
  compressedTextBlocks,
  InflateError,
  readCompressedTextHeader,
} from "@hoorse/protocol/binary-frames/compressed-text";
import { TextFrameWindow } from "@hoorse/protocol/binary-frames/compressed-text-codec";
import { MAX_WEBSOCKET_MESSAGE_BYTES } from "@hoorse/protocol/websocket-message-limit";
import { constants, inflateRawSync } from "node:zlib";

/** Reads one socket's compressed text frames over zlib, as the app's native reader does (`core/hosts/text-frames.ts`). */
export function zlibTextFrameReader() {
  const window = new TextFrameWindow();
  const decoder = new TextDecoder();
  return {
    read(frame: Uint8Array): string {
      const { length, checksum } = readCompressedTextHeader(frame, MAX_WEBSOCKET_MESSAGE_BYTES);
      const dictionary = window.dictionary();
      const text = new Uint8Array(
        inflateRawSync(compressedTextBlocks(frame), {
          finishFlush: constants.Z_SYNC_FLUSH,
          ...(dictionary.length > 0 ? { dictionary } : {}),
        }),
      );
      if (text.length !== length || adler32(text) !== checksum)
        throw new InflateError("Compressed text does not match its header");
      window.append(text);
      return decoder.decode(text);
    },
  };
}
