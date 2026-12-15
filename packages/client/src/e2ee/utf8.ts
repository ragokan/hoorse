const decoder = new TextDecoder();
const encoder = new TextEncoder();
const CHUNK_BYTES = 0x8000;
// Hermes has no native TextDecoder: the installed polyfill decodes in JavaScript and is about 20
// times slower than the engine's string builtins (packages/app/src/utils/decode-utf8.native.ts).
const hermes = typeof (globalThis as { HermesInternal?: unknown }).HermesInternal === "object";

export function encodeUtf8(text: string): Uint8Array {
  return encoder.encode(text);
}

/** Decodes UTF-8 like a WebSocket text frame: a leading byte order mark is dropped. */
export function decodeUtf8(bytes: Uint8Array): string {
  if (!hermes) return decoder.decode(bytes);
  let binary = "";
  for (let index = 0; index < bytes.length; index += CHUNK_BYTES) {
    const chunk = bytes.subarray(index, index + CHUNK_BYTES) as unknown as number[];
    binary += String.fromCharCode.apply(null, chunk);
  }
  let text: string;
  try {
    // escape() turns each byte above 0x7f into %XX, which decodeURIComponent reads as UTF-8.
    text = decodeURIComponent(escape(binary));
  } catch {
    return decoder.decode(bytes);
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
