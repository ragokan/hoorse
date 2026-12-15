import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installTestOpenCode, OpenCodeInstallError } from "./opencode-binary";

const root = await mkdtemp(join(tmpdir(), "opencode-binary-"));
afterAll(() => rm(root, { recursive: true, force: true }));

const tarball = (files: Record<string, string>) =>
  new Bun.Archive(files, { compress: "gzip" }).bytes();

/** Installs a version from a one-shot local artifact, so no registry is involved. */
async function install(bytes: Uint8Array<ArrayBuffer>) {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(bytes) });
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  try {
    return await installTestOpenCode({
      version: "9.9.9",
      cacheRoot: await mkdtemp(join(root, "cache-")),
      artifact: { url: `http://127.0.0.1:${server.port}/cli.tgz`, integrity, member: "opencode" },
    });
  } finally {
    await server.stop(true);
  }
}

test("the verified tarball's executable is extracted and made runnable", async () => {
  const { binary } = await install(await tarball({ opencode: "#!/bin/sh\necho ok\n" }));
  expect((await stat(binary)).mode & 0o111).not.toBe(0);
  expect(await Bun.file(binary).text()).toBe("#!/bin/sh\necho ok\n");
});

test("a tarball without the executable fails as an install error", async () => {
  const error = await install(await tarball({ "other.txt": "x" })).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(OpenCodeInstallError);
  expect((error as Error).message).toBe("OpenCode tarball has no opencode");
});

test("bytes that are not a tarball fail as an install error naming the extractor's error", async () => {
  const error = await install(new TextEncoder().encode("not a tarball")).catch(
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(OpenCodeInstallError);
  expect((error as Error).message).toBe("Extracting OpenCode: ReadError");
});
