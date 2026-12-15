import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { startOpenCode } from "../../../../test-utils/opencode";
import { startFakeModel } from "../../../../test-utils/opencode-model";
import { copyPlugin } from "opencode-improved/src/delegation-catalog/fixtures/plugin-copy.js";

// The plugin's `sessions.message_index` output (opencode-improved src/messages/register.ts), as far as
// this test reads it.
interface MessageIndexOutput {
  data: { id: string; byteSize: number; sha256?: string }[];
  cursor: unknown;
  content?:
    | { state: "changed" | "too_large" }
    | { state: "ready"; offset: number; data: string; nextOffset: number | null };
}

async function register(service: Awaited<ReturnType<typeof startOpenCode>>, url: string) {
  const folder = path.join(service.root, "state/opencode");
  await mkdir(folder, { recursive: true });
  await writeFile(
    path.join(folder, "service.json"),
    JSON.stringify({
      url,
      pid: service.pid,
      password: service.password,
      version: "2.2.6",
    }),
  );
}

test("native message recovery chunks preserve file bytes, native cursors and the text guard", async () => {
  const copy = await copyPlugin();
  const model = startFakeModel({ turns: [{ text: "ready" }] });
  let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
  try {
    service = await startOpenCode({ plugins: [copy.directory], config: model.config });
    await register(service, service.url);
    const session = await service.client.session.create({
      location: { directory: service.directory },
    });
    await service.client.session.prompt({
      sessionID: session.id,
      text: "Read an inline attachment",
      files: [
        {
          name: "large.txt",
          uri: `data:text/plain;base64,${Buffer.alloc(7 * 1024 * 1024, 90).toString("base64")}`,
        },
      ],
    });
    await service.client.experimental.session.wait(
      { sessionID: session.id },
      { signal: AbortSignal.timeout(20000) },
    );
    const scope = { sessionID: session.id, order: "desc" as const, type: "user" as const };
    const native = await service.client.message.list({ ...scope, limit: 1 });
    const original = Buffer.from(JSON.stringify(native.data[0]));
    const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    const call = async (content?: { id: string; sha256: string; offset: number }) => {
      if (!service) throw new Error("Private native service not started");
      return (
        await service.client.rpc.call({
          rpcID: "opencode-improved",
          method: "sessions.message_index",
          input: { ...scope, ...(content ? { content } : {}) },
          location: { directory: service.directory },
        })
      ).output as MessageIndexOutput;
    };
    const indexed = await call();
    const entry = indexed.data[0];
    expect(original.length).toBeGreaterThan(8 * 1024 * 1024);
    expect(entry?.sha256).toBe(digest(original));
    expect(indexed.cursor).toEqual(native.cursor);
    if (!entry?.sha256) throw new Error("Expected recoverable native file payload");
    const chunks: Buffer[] = [];
    let offset = 0;
    for (;;) {
      const result = await call({ id: entry.id, sha256: entry.sha256, offset });
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(8 * 1024 * 1024);
      expect(result.cursor).toEqual(native.cursor);
      if (result.content?.state !== "ready") throw new Error("Expected unchanged native content");
      expect(result.content.offset).toBe(offset);
      const bytes = Buffer.from(result.content.data, "base64");
      expect(bytes.length).toBeLessThanOrEqual(2 * 1024 * 1024);
      chunks.push(bytes);
      if (result.content.nextOffset === null) break;
      offset = result.content.nextOffset;
    }
    expect(digest(Buffer.concat(chunks))).toBe(digest(original));
    expect((await call({ id: entry.id, sha256: "0".repeat(64), offset: 0 })).content?.state).toBe(
      "changed",
    );
    expect(
      digest(
        Buffer.from(
          JSON.stringify((await service.client.message.list({ ...scope, limit: 1 })).data[0]),
        ),
      ),
    ).toBe(digest(original));
    await service.client.session.prompt({
      sessionID: session.id,
      text: "x".repeat(9 * 1024 * 1024),
    });
    await service.client.experimental.session.wait(
      { sessionID: session.id },
      { signal: AbortSignal.timeout(20000) },
    );
    const text = await call();
    expect(text.data[0]?.byteSize).toBeGreaterThan(8 * 1024 * 1024);
    expect(text.data[0]?.sha256).toBeUndefined();
  } finally {
    await service?.stop();
    await model.stop();
    await copy.stop();
  }
}, 60000);
