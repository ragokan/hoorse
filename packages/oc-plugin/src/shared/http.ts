/** Reads a reply body of at most `limit` bytes, by its stated length and then by counting. */
export async function readBoundedBytes(
  response: Response,
  limit: number,
  tooLarge: () => Error = () => new Error("Reply is too large"),
): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    // Cancelling only releases the unread body; the size error thrown next is the failure that counts.
    await response.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty reply");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value.byteLength > limit - size) {
        // Cancelling only releases the rest of the body; the size error thrown next is the failure that counts.
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      size += chunk.value.byteLength;
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

/** Reads a JSON reply of at most `limit` bytes. */
export async function readBoundedJson(
  response: Response,
  limit: number,
  tooLarge?: () => Error,
): Promise<unknown> {
  return JSON.parse((await readBoundedBytes(response, limit, tooLarge)).toString("utf8"));
}
