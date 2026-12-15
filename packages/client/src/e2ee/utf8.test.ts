import { afterAll, expect, spyOn, test } from "bun:test";

// The module picks its decoder when it loads, so the Hermes copy is a second instance, loaded
// while the global Hermes sets is present.
const globals = globalThis as { HermesInternal?: unknown };
globals.HermesInternal = {};
const hermesSpecifier = "./utf8.js?hermes";
const { decodeUtf8, encodeUtf8 } = (await import(hermesSpecifier)) as typeof import("./utf8.js");
delete globals.HermesInternal;
const decode = spyOn(TextDecoder.prototype, "decode");
afterAll(() => decode.mockRestore());

const reference = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

test("decodes text frames on Hermes without TextDecoder, as TextDecoder would", () => {
  const texts = [
    "",
    "plain",
    "é",
    "日本語",
    "😀 a 𝄞",
    "\uFEFFa leading byte order mark",
    // A multi-byte character across the decoder's 32 KiB chunk boundary.
    `${"a".repeat(0x8000 - 1)}é${"b".repeat(0x8000)}😀`,
  ];
  for (const text of texts) {
    const bytes = encodeUtf8(text);
    const expected = reference(bytes);
    decode.mockClear();
    expect(decodeUtf8(bytes)).toBe(expected);
    expect(decode).not.toHaveBeenCalled();
  }
});

test("hands malformed UTF-8 to TextDecoder, which replaces it", () => {
  for (const bytes of [
    new Uint8Array([0xff, 0x61]),
    new Uint8Array([0x61, 0xe6, 0x97]),
    new Uint8Array([0xed, 0xa0, 0x80]),
  ]) {
    expect(decodeUtf8(bytes)).toBe(reference(bytes));
  }
});
