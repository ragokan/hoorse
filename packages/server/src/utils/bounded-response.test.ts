import { expect, test } from "bun:test";
import { readBoundedBytes } from "./bounded-response.js";

const tooLarge = () => new Error("too large");

function stream(chunks: string[], onCancel: () => void) {
  const encoder = new TextEncoder();
  let next = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next < chunks.length) controller.enqueue(encoder.encode(chunks[next++]));
      else controller.close();
    },
    cancel: onCancel,
  });
}

test("reads a body that fits the limit", async () => {
  const bytes = await readBoundedBytes(new Response("abc"), 3, tooLarge);
  expect(bytes.toString()).toBe("abc");
});

test("a declared length over the limit fails before the body is read, and cancels it", async () => {
  let cancelled = false;
  const response = new Response(
    stream(["ab"], () => (cancelled = true)),
    { headers: { "content-length": "100" } },
  );
  await expect(readBoundedBytes(response, 10, tooLarge)).rejects.toThrow("too large");
  expect(cancelled).toBe(true);
});

test("an undeclared body over the limit fails by counting, and cancels what is left", async () => {
  let cancelled = false;
  const response = new Response(stream(["abcd", "efgh", "ij"], () => (cancelled = true)));
  await expect(readBoundedBytes(response, 6, tooLarge)).rejects.toThrow("too large");
  expect(cancelled).toBe(true);
});
