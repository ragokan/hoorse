import { describe, expect, test } from "bun:test";
import { constants, deflateRawSync, deflateSync } from "node:zlib";
import {
  adler32,
  COMPRESSED_TEXT_HEADER_BYTES,
  COMPRESSED_TEXT_OPCODE,
  InflateError,
  TEXT_COMPRESSION_WINDOW_BYTES,
} from "./compressed-text.js";
import { TextFrameInflater, TextFrameWindow } from "./compressed-text-codec.js";
import { TextFrameStreamReader } from "./compressed-text-stream.js";
import { inflateRaw } from "./inflate-raw.js";
import { WSHelloMessageSchema } from "../messages.js";
import { MAX_WEBSOCKET_MESSAGE_BYTES } from "../websocket-message-limit.js";

// A seeded generator keeps failures reproducible.
function random(seed: number): (n: number) => number {
  let state = seed >>> 0;
  return (n) => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state % n;
  };
}

function sample(next: (n: number) => number): Buffer {
  const size = [0, 1, 17, 300, 5_000, 70_000][next(6)]!;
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

describe("inflateRaw", () => {
  test("matches zlib across levels, strategies, window sizes and dictionaries", () => {
    const next = random(7);
    for (let i = 0; i < 400; i++) {
      const data = sample(next);
      const dictionary = next(3) === 0 ? Buffer.alloc(0) : sample(next).subarray(0, 32_768);
      const packed = deflateRawSync(data, {
        level: next(10),
        windowBits: 9 + next(7),
        memLevel: 1 + next(9),
        strategy: next(5),
        ...(dictionary.length > 0 ? { dictionary } : {}),
      });
      expect(Buffer.from(inflateRaw(packed, dictionary, 1 << 24)).equals(data)).toBe(true);
    }
  });

  test("throws InflateError for truncated or corrupted input and never runs on", () => {
    const next = random(11);
    for (let i = 0; i < 400; i++) {
      const data = sample(next);
      const packed = deflateRawSync(data, { level: next(10) });
      const cut = packed.subarray(0, next(packed.length));
      const flipped = Buffer.from(packed);
      if (flipped.length > 0) flipped[next(flipped.length)]! ^= 1 << next(8);
      for (const input of [cut, flipped]) {
        try {
          inflateRaw(input, new Uint8Array(0), 1 << 24);
        } catch (error) {
          expect(error).toBeInstanceOf(InflateError);
        }
      }
    }
  });

  test("reads sync-flushed blocks to the end of input, which must end on the flush", () => {
    const next = random(13);
    for (let i = 0; i < 100; i++) {
      const data = sample(next);
      const packed = deflateRawSync(data, { finishFlush: constants.Z_SYNC_FLUSH });
      expect(Buffer.from(inflateRaw(packed, new Uint8Array(0), 1 << 24)).equals(data)).toBe(true);
      expect(() => inflateRaw(packed.subarray(0, -4), new Uint8Array(0), 1 << 24)).toThrow(
        InflateError,
      );
    }
  });

  test("refuses output past the limit", () => {
    const packed = deflateRawSync(Buffer.alloc(1 << 20));
    expect(() => inflateRaw(packed, new Uint8Array(0), 1 << 16)).toThrow(InflateError);
  });
});

describe("TextFrameWindow", () => {
  test("keeps the last 32 KiB of what it was given, oldest first", () => {
    const window = new TextFrameWindow();
    let all = Buffer.alloc(0);
    const next = random(3);
    for (let i = 0; i < 200; i++) {
      const chunk = Buffer.from(
        Array.from({ length: [1, 100, 5_000, 40_000][next(4)]! }, () => next(256)),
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

// Native apps inflate on the JS thread; web and desktop use DecompressionStream.
const readers = {
  native: () => {
    const inflater = new TextFrameInflater();
    return async (frame: Uint8Array) => Buffer.from(inflater.inflate(frame)).toString();
  },
  stream: () => {
    const reader = new TextFrameStreamReader(100);
    return (frame: Uint8Array) => reader.read(frame);
  },
};

for (const [name, createReader] of Object.entries(readers)) {
  describe(`compressed text frames read ${name}`, () => {
    test("in order, against the window they built", async () => {
      const encode = encoder();
      const read = createReader();
      const sizes: number[] = [];
      for (const text of TEXTS) {
        const frame = encode(text);
        expect(await read(frame)).toBe(text);
        sizes.push(frame.length);
      }
      // Later deltas compress against the earlier ones.
      expect(sizes[40]!).toBeLessThan(Buffer.byteLength(TEXTS[40]!) / 4);
    });

    test("a frame with a wrong checksum fails, and so does every frame after it", async () => {
      const encode = encoder();
      const read = createReader();
      expect(await read(encode('{"n":1}'))).toBe('{"n":1}');
      const bad = encode('{"n":2}');
      bad[8]! ^= 1;
      await expect(read(bad)).rejects.toBeInstanceOf(InflateError);
      await expect(read(encode('{"n":3}'))).rejects.toBeInstanceOf(InflateError);
    });

    test("a frame read against the wrong window fails", async () => {
      const encode = encoder();
      const first = encode(JSON.stringify({ text: "shared prefix ".repeat(50) }));
      const second = encode(JSON.stringify({ text: "shared prefix ".repeat(50), n: 2 }));
      // The first frame was lost: the second refers back into text this reader never read.
      expect(first.length).toBeGreaterThan(0);
      await expect(createReader()(second)).rejects.toBeInstanceOf(InflateError);
    });

    test("a frame whose header misstates its length fails", async () => {
      for (const change of [1, -1]) {
        const encode = encoder();
        const read = createReader();
        const frame = encode(JSON.stringify({ text: "streamed text ".repeat(20) }));
        frame.writeUInt32BE(frame.readUInt32BE(1) + change, 1);
        await expect(read(frame)).rejects.toBeInstanceOf(InflateError);
      }
    });

    test("a frame past the message limit fails before it inflates", async () => {
      const frame = encoder()("{}");
      frame.writeUInt32BE(MAX_WEBSOCKET_MESSAGE_BYTES + 1, 1);
      await expect(createReader()(frame)).rejects.toBeInstanceOf(InflateError);
    });

    test("a header that claims more text than its blocks can hold fails before it inflates", async () => {
      // Under the message limit, but past DEFLATE's 1032:1: the web reader would otherwise
      // allocate the stated length and wait out its deadline for text that never comes.
      const frame = encoder()("{}");
      frame.writeUInt32BE((frame.length - COMPRESSED_TEXT_HEADER_BYTES + 4) * 1032 + 1, 1);
      await expect(createReader()(frame)).rejects.toThrow("more text than its blocks can hold");
    });
  });
}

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
