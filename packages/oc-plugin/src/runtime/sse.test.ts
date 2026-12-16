import { expect, test } from "bun:test";
import { sseReader } from "./sse";

const encoder = new TextEncoder();
class TooLarge extends Error {}
const reader = (limit = 1024) => sseReader(limit, () => new TooLarge());

function frames(sse: ReturnType<typeof reader>, ...chunks: (string | Uint8Array)[]) {
  const out: string[] = [];
  for (const chunk of chunks) for (const data of sse.push(chunk)) out.push(data);
  return out;
}

test("a frame is the data lines it carries, joined by newlines, without one optional space", () => {
  expect(
    frames(
      reader(),
      'event: x\ndata: {"a":1}\n\n',
      "data:no-space\n\n",
      "data:  two spaces\ndata\ndata: second\n\n",
    ),
  ).toEqual(['{"a":1}', "no-space", " two spaces\n\nsecond"]);
});

test("a comment or heartbeat frame yields an empty string instead of being dropped", () => {
  expect(frames(reader(), ": connected\n\n", 'data: {"a":1}\n\n', ": heartbeat\n\n")).toEqual([
    "",
    '{"a":1}',
    "",
  ]);
});

test("frames split at any byte, including inside a multi-byte character, read the same", () => {
  const text = 'data: {"text":"héllo €"}\n\ndata: second\n\n';
  const bytes = encoder.encode(text);
  for (let cut = 1; cut < bytes.length; cut++)
    expect(frames(reader(), bytes.slice(0, cut), bytes.slice(cut))).toEqual([
      '{"text":"héllo €"}',
      "second",
    ]);
});

test("CRLF and bare CR line endings read as line ends, even when a pair is split across chunks", () => {
  expect(frames(reader(), "data: a\r\n\r\ndata: b\r", "\n\r", "\n")).toEqual(["a", "b"]);
  expect(frames(reader(), "data: a\r\ndata: b\r\n\r\n")).toEqual(["a\nb"]);
  expect(frames(reader(), "data: a\r\rdata: b\r\r")).toEqual(["a", "b"]);
});

test("a leading byte-order mark is ignored", () => {
  expect(frames(reader(), "\uFEFFdata: a\n\n")).toEqual(["a"]);
  expect(
    frames(reader(), new Uint8Array([0xef, 0xbb, 0xbf]), encoder.encode("data: a\n\n")),
  ).toEqual(["a"]);
});

test("an incomplete frame stays buffered for the next chunk", () => {
  const sse = reader();
  expect(frames(sse, "data: a\n\ndata: b")).toEqual(["a"]);
  expect(frames(sse, "\n\n")).toEqual(["b"]);
});

test("frames before an oversized one are yielded before the overflow is raised", () => {
  const sse = reader(8);
  const seen: string[] = [];
  expect(() => {
    for (const data of sse.push(`data: a\n\ndata: ${"x".repeat(20)}\n\ndata: after\n\n`))
      seen.push(data);
  }).toThrow(TooLarge);
  expect(seen).toEqual(["a"]);
});

test("a frame built from many lines is bounded as a whole", () => {
  expect(() => frames(reader(8), "data: 12345\ndata: 67890\n\n")).toThrow(TooLarge);
  expect(frames(reader(8), "data: 1234\ndata: 567\n\n")).toEqual(["1234\n567"]);
});

test("the unfinished remainder is bounded too, but an event exactly at the limit is accepted", () => {
  expect(frames(reader(8), "data: 12345678\n\n")).toEqual(["12345678"]);
  expect(() => frames(reader(8), "data: 123456789")).toThrow(TooLarge);
  const sse = reader(16);
  frames(sse, "data: 12345");
  expect(() => frames(sse, "6789abcdef")).toThrow(TooLarge);
});
