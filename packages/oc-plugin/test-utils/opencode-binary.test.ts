import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installTestOpenCode, OpenCodeInstallError, stagedOpenCode } from "./opencode-binary";

const root = await mkdtemp(join(tmpdir(), "opencode-binary-"));
afterAll(() => rm(root, { recursive: true, force: true }));

const tarball = (files: Record<string, string>) =>
  new Bun.Archive(files, { compress: "gzip" }).bytes();

/** Installs a version from a one-shot local artifact, so no registry is involved. */
async function install(bytes: Uint8Array<ArrayBuffer>, cacheRoot?: string) {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(bytes) });
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  try {
    return await installTestOpenCode({
      version: "9.9.9",
      cacheRoot: cacheRoot ?? (await mkdtemp(join(root, "cache-"))),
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
  expect(error).toHaveProperty("message", "OpenCode tarball has no opencode");
});

test("bytes that are not a tarball fail as an install error naming the extractor's error", async () => {
  const error = await install(new TextEncoder().encode("not a tarball")).catch(
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(OpenCodeInstallError);
  expect(error).toHaveProperty("message", "Extracting OpenCode: ReadError");
});

/** A cache that holds an `opencode-aot`, with or without its SHA-256 receipt; no registry answers, so a download would fail. */
async function hostBuilt(receipt: string | undefined) {
  const cacheRoot = await mkdtemp(join(root, "cache-"));
  const directory = join(cacheRoot, "9.9.9", `${process.platform}-${process.arch}`);
  await Bun.write(join(directory, "opencode-aot"), "#!/bin/sh\necho aot\n");
  await chmod(join(directory, "opencode-aot"), 0o755);
  if (receipt) await Bun.write(join(directory, "opencode-aot.sha256"), receipt);
  return {
    cacheRoot,
    directory,
    start: () =>
      installTestOpenCode({ version: "9.9.9", cacheRoot, registryURL: "http://127.0.0.1:1" }),
    staged: () => stagedOpenCode({ version: "9.9.9", cacheRoot }),
  };
}
const digest = createHash("sha256").update("#!/bin/sh\necho aot\n").digest("hex");

test("a host-built binary with its SHA-256 receipt is the tested one, and nothing is downloaded", async () => {
  const { directory, start } = await hostBuilt(`${digest}\n`);
  expect((await start()).binary).toBe(join(directory, "opencode-aot"));
});

test("a host-built binary that does not match its receipt fails as an integrity error", async () => {
  const { start } = await hostBuilt(`${"0".repeat(64)}\n`);
  await expect(start()).rejects.toThrow("integrity mismatch");
});

test("a host-built binary without a receipt is not used: the download is", async () => {
  const { cacheRoot, directory } = await hostBuilt(undefined);
  const { binary } = await install(
    await tarball({ opencode: "#!/bin/sh\necho official\n" }),
    cacheRoot,
  );
  expect(binary).toBe(join(directory, "opencode"));
});

test("stagedOpenCode names the host-built binary by its digest, and nothing when there is none or no receipt", async () => {
  expect(await (await hostBuilt(`${digest}\n`)).staged()).toBe(digest);
  expect(await (await hostBuilt(undefined)).staged()).toBeUndefined();
  const empty = await mkdtemp(join(root, "cache-"));
  expect(await stagedOpenCode({ version: "9.9.9", cacheRoot: empty })).toBeUndefined();
});

test("stagedOpenCode fails on a digest that does not match, as installTestOpenCode does", async () => {
  const { staged } = await hostBuilt(`${"0".repeat(64)}\n`);
  await expect(staged()).rejects.toThrow("integrity mismatch");
});
