import { expect, test } from "bun:test";
import { readBoundedBytes, readBoundedJson } from "./http";

const encode = (text: string) => new TextEncoder().encode(text);

/** A body that never ends and whose cancel() rejects, like a connection that dies mid-reply. */
function endless(headers: Record<string, string> = {}) {
  const stream = new ReadableStream<Uint8Array>({
    pull: (controller) => controller.enqueue(new Uint8Array(10)),
    cancel: () => Promise.reject(new Error("cancel failed")),
  });
  return new Response(stream, { headers });
}

test("a reply under the cap is read across chunks and its reader released", async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encode('{"a":'));
      controller.enqueue(encode("[1,2]}"));
      controller.close();
    },
  });
  const response = new Response(stream);
  expect(await readBoundedJson(response, 64)).toEqual({ a: [1, 2] });
  expect(response.body?.locked).toBe(false);
});

test("an oversized reply reports the size error, not a failing cancel", async () => {
  await expect(readBoundedJson(endless(), 25)).rejects.toThrow("Reply is too large");
  await expect(readBoundedJson(endless({ "content-length": "1000" }), 25)).rejects.toThrow(
    "Reply is too large",
  );
});

test("an oversized reply raises the caller's own error and releases the reader", async () => {
  class TooLarge extends Error {}
  const response = endless();
  await expect(readBoundedJson(response, 25, () => new TooLarge("mine"))).rejects.toBeInstanceOf(
    TooLarge,
  );
  expect(response.body?.locked).toBe(false);
});

test("a reply with no body is empty", async () => {
  await expect(readBoundedJson(new Response(null), 25)).rejects.toThrow("Empty reply");
});

test("a declared length over the cap fails before the body is read, and cancels it", async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull: (controller) => controller.enqueue(encode("ab")),
    cancel: () => void (cancelled = true),
  });
  const response = new Response(stream, { headers: { "content-length": "100" } });
  await expect(readBoundedBytes(response, 10)).rejects.toThrow("Reply is too large");
  expect(cancelled).toBe(true);
});

test("bytes under the cap come back as they arrived", async () => {
  expect((await readBoundedBytes(new Response("abc"), 3)).toString()).toBe("abc");
});
