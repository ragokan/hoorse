import { describe, expect, test } from "bun:test";
import { constants, deflateRawSync, deflateSync } from "node:zlib";
import {
  adler32,
  COMPRESSED_TEXT_HEADER_BYTES,
  COMPRESSED_TEXT_OPCODE,
  readCompressedTextHeader,
  TEXT_COMPRESSION_WINDOW_BYTES,
} from "./compressed-text.js";
import { TextFrameWindow } from "./compressed-text-codec.js";
import { WSHelloMessageSchema } from "../messages.js";
import { MAX_WEBSOCKET_MESSAGE_BYTES } from "../websocket-message-limit.js";
import { zlibTextFrameReader } from "../../../../test-utils/text-frame-reader.js";

// A seeded generator keeps failures reproducible.
function random(seed: number): (n: number) => number {
  let state = seed >>> 0;
  return (n) => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state % n;
  };
}

function sample(next: (n: number) => number): Buffer {
  const size = [0, 1, 17, 300, 5_000, 70_000][next(6)];
  switch (next(4)) {
    case 0:
      return Buffer.from(Array.from({ length: size }, () => next(256)));
    case 1:
      return Buffer.alloc(size, next(256));
    case 2: {
      let text = "";
      while (text.length < size)
        text += JSON.stringify({
          type: "session.text.delta",
          n: next(1e6),
          delta: "lorem ".repeat(next(6)),
        });
      return Buffer.from(text.slice(0, size));
    }
    default:
      return Buffer.from(Array.from({ length: size }, () => next(4)));
  }
}

describe("TextFrameWindow", () => {
  test("keeps the last 32 KiB of what it was given, oldest first", () => {
    const window = new TextFrameWindow();
    let all = Buffer.alloc(0);
    const next = random(3);
    for (let i = 0; i < 200; i++) {
      const chunk = Buffer.from(
        Array.from({ length: [1, 100, 5_000, 40_000][next(4)] }, () => next(256)),
      );
      window.append(chunk);
      all = Buffer.concat([all, chunk]).subarray(-TEXT_COMPRESSION_WINDOW_BYTES);
      expect(Buffer.from(window.dictionary()).equals(all)).toBe(true);
    }
  });
});

// The frame as the daemon writes it (`TextFrameCompressor` in the server package).
function encoder() {
  const window = new TextFrameWindow();
  return (text: string) => {
    const bytes = Buffer.from(text, "utf8");
    const dictionary = window.dictionary();
    const packed = deflateRawSync(bytes, {
      finishFlush: constants.Z_SYNC_FLUSH,
      ...(dictionary.length > 0 ? { dictionary } : {}),
    });
    window.append(bytes);
    const frame = Buffer.alloc(COMPRESSED_TEXT_HEADER_BYTES + packed.length - 4);
    frame[0] = COMPRESSED_TEXT_OPCODE;
    frame.writeUInt32BE(bytes.length, 1);
    frame.writeUInt32BE(adler32(bytes), 5);
    packed.copy(frame, COMPRESSED_TEXT_HEADER_BYTES, 0, packed.length - 4);
    return frame;
  };
}

const TEXTS = [
  ...Array.from({ length: 50 }, (_, n) =>
    JSON.stringify({ type: "delta", n, text: "streamed text ".repeat(3) }),
  ),
  "é😀".repeat(30_000),
  JSON.stringify({ page: "x".repeat(100_000) }),
  "",
  JSON.stringify({ type: "delta", n: 51 }),
];

describe("compressed text frames", () => {
  test("read in order, against the window they built", () => {
    const encode = encoder();
    const reader = zlibTextFrameReader();
    const frames = TEXTS.map(encode);
    expect(frames.map((frame) => reader.read(frame))).toEqual(TEXTS);
    // Later deltas compress against the earlier ones.
    expect(frames[40].length).toBeLessThan(Buffer.byteLength(TEXTS[40]) / 4);
  });

  // Both are refused from the header, before anything allocates the stated length.
  test.each([
    ["past the message limit", () => MAX_WEBSOCKET_MESSAGE_BYTES + 1, "too large"],
    [
      "more than its blocks can hold",
      (bytes: number) => (bytes - COMPRESSED_TEXT_HEADER_BYTES + 4) * 1032 + 1,
      "more text than its blocks can hold",
    ],
  ])("a header that states a length %s fails", (_name, stated, message) => {
    const frame = encoder()("{}");
    frame.writeUInt32BE(stated(frame.length), 1);
    expect(() => readCompressedTextHeader(frame, MAX_WEBSOCKET_MESSAGE_BYTES)).toThrow(message);
  });
});

test("adler32 matches the trailer zlib writes", () => {
  expect(adler32(Buffer.from("Wikipedia"))).toBe(0x11e60398);
  const next = random(5);
  for (const data of [Buffer.alloc(0), Buffer.alloc(200_000, 0xff), sample(next), sample(next)]) {
    const zlibStream = deflateSync(data);
    expect(adler32(data)).toBe(zlibStream.readUInt32BE(zlibStream.length - 4));
  }
});

describe("hello compression", () => {
  const hello = { type: "hello", clientId: "c", clientType: "mobile", protocolVersion: 2 } as const;

  test("is optional and accepts encodings this release does not read", () => {
    expect(WSHelloMessageSchema.assert(hello).compression).toBeUndefined();
    expect(
      WSHelloMessageSchema.assert({ ...hello, compression: ["zstd", "deflate"] }).compression,
    ).toEqual(["zstd", "deflate"]);
  });

  test("a hello field this release does not know is allowed", () => {
    expect(WSHelloMessageSchema.allows({ ...hello, laterField: ["x"] })).toBe(true);
  });
});
