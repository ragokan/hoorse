/** Reads a JSON reply of at most `limit` bytes, by its stated length and then by counting. */
export async function readBoundedJson(
  response: Response,
  limit: number,
  tooLarge: () => Error = () => new Error("Reply is too large"),
): Promise<unknown> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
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
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      size += chunk.value.byteLength;
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
}
