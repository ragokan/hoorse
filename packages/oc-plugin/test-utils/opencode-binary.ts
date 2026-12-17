import { constants, createReadStream } from "node:fs";
import {
  access,
  appendFile,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  rename,
  rm,
  rmdir,
} from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";
import { parseOpenCodeVersion, TESTED_OPENCODE_VERSION } from "../src/opencode-version.js";

const REGISTRY = "https://registry.npmjs.org";

export interface OpenCodeInstallOptions {
  version?: string;
  cacheRoot?: string;
  registryURL?: string;
  artifact?: { url: string; integrity: string; member: "opencode" };
  /** A GitHub release zip with the executable at its root. */
  releaseZip?: { url: string; integrity: string };
}

export interface OpenCodeBinary {
  binary: string;
  version: string;
}

interface RegistryRelease {
  version: string;
  integrity: string;
}

export class OpenCodeInstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenCodeInstallError";
  }
}

function target(): string {
  if (process.platform !== "darwin") {
    throw new OpenCodeInstallError(`Unsupported OpenCode test OS: ${process.platform}`);
  }
  if (process.arch !== "arm64" && process.arch !== "x64") {
    throw new OpenCodeInstallError(`Unsupported OpenCode test architecture: ${process.arch}`);
  }
  return `${process.platform}-${process.arch}`;
}

export function testOpenCodeVersion(): string {
  // The nightly job sets a concrete latest version; ordinary runs require the tested release.
  return parseOpenCodeVersion(process.env.HOORSE_TEST_OPENCODE_VERSION ?? TESTED_OPENCODE_VERSION);
}

async function release(registryURL: string, version: string): Promise<RegistryRelease> {
  const name = encodeURIComponent(`@opencode/cli-${target()}`).replace("%40", "@");
  const response = await fetch(`${registryURL}/${name}/${version}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok)
    throw new OpenCodeInstallError(`OpenCode registry metadata: HTTP ${response.status}`);
  const metadata: unknown = await response.json();
  if (
    typeof metadata !== "object" ||
    metadata === null ||
    !("version" in metadata) ||
    typeof metadata.version !== "string"
  ) {
    throw new OpenCodeInstallError("OpenCode registry metadata has no version");
  }
  const resolved = parseOpenCodeVersion(metadata.version);
  if (version !== "latest" && resolved !== version) {
    throw new OpenCodeInstallError(`OpenCode registry returned ${resolved}; expected ${version}`);
  }
  if (
    !("dist" in metadata) ||
    typeof metadata.dist !== "object" ||
    metadata.dist === null ||
    !("integrity" in metadata.dist) ||
    typeof metadata.dist.integrity !== "string"
  ) {
    throw new OpenCodeInstallError("OpenCode registry metadata has no tarball integrity");
  }
  return { version: resolved, integrity: metadata.dist.integrity };
}

export async function latestOpenCodeVersion(registryURL = REGISTRY): Promise<string> {
  return (await release(registryURL, "latest")).version;
}

async function executable(
  path: string,
  algorithm: "sha256" | "sha512" = "sha512",
): Promise<boolean> {
  try {
    if (!(await lstat(path)).isFile()) {
      throw new OpenCodeInstallError(
        `Cached OpenCode integrity mismatch: expected a regular file at ${path}`,
      );
    }
    await access(path, constants.X_OK);
    const expected = (await Bun.file(`${path}.${algorithm}`).text()).trim();
    if (
      expected.length !== (algorithm === "sha512" ? 128 : 64) ||
      !/^[a-f0-9]+$/.test(expected) ||
      (await binaryDigest(path, algorithm)) !== expected
    ) {
      throw new OpenCodeInstallError(`Cached OpenCode integrity mismatch: ${path}`);
    }
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

async function binaryDigest(
  path: string,
  algorithm: "sha256" | "sha512" = "sha512",
): Promise<string> {
  const digest = new Bun.CryptoHasher(algorithm);
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest("hex");
}

function verifyIntegrity(archive: Buffer, integrity: string): void {
  const match = /^(sha256|sha512)-([A-Za-z0-9+/]+={0,2})$/.exec(integrity);
  if (!match)
    throw new OpenCodeInstallError(
      "Unsupported OpenCode tarball integrity; expected sha256 or sha512",
    );
  const expected = Buffer.from(match[2], "base64");
  const actual = new Bun.CryptoHasher(match[1] as "sha256" | "sha512").update(archive).digest();
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new OpenCodeInstallError("OpenCode tarball integrity mismatch");
  }
}

async function download(
  options: OpenCodeInstallOptions & { version: string; registryURL: string },
  stage: string,
  binary: string,
): Promise<void> {
  const filename = `cli-${target()}-${options.version}.tgz`;
  const { releaseZip } = options;
  const metadata = (releaseZip && { ...releaseZip, member: "opencode" }) ??
    options.artifact ?? {
      integrity: (await release(options.registryURL, options.version)).integrity,
      url: `${options.registryURL}/@opencode/cli-${target()}/-/${filename}`,
      member: "package/bin/opencode",
    };
  const response = await fetch(metadata.url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new OpenCodeInstallError(`OpenCode tarball: HTTP ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  verifyIntegrity(archive, metadata.integrity);
  if (releaseZip) {
    const path = join(stage, "release.zip");
    await Bun.write(path, archive);
    const extract = Bun.spawn(["unzip", "-q", path, metadata.member, "-d", stage], {
      stdout: "ignore",
      stderr: "pipe",
    });
    const stderr = await new Response(extract.stderr).text();
    if (await extract.exited) throw new OpenCodeInstallError(`Extracting OpenCode: ${stderr}`);
  } else {
    const count = await new Bun.Archive(archive)
      .extract(stage, { glob: metadata.member })
      .catch((error: unknown) => {
        throw new OpenCodeInstallError(`Extracting OpenCode: ${(error as Error).message}`);
      });
    if (count === 0) throw new OpenCodeInstallError(`OpenCode tarball has no ${metadata.member}`);
  }
  const extracted = join(stage, metadata.member);
  if (!(await lstat(extracted)).isFile())
    throw new OpenCodeInstallError("OpenCode tarball executable is not a regular file");
  await chmod(extracted, 0o755);
  const receipt = join(stage, "opencode.sha512");
  await Bun.write(receipt, await binaryDigest(extracted));
  await rename(receipt, `${binary}.sha512`);
  await rename(extracted, binary);
}

function cacheLocation(options: OpenCodeInstallOptions) {
  const version = parseOpenCodeVersion(options.version ?? TESTED_OPENCODE_VERSION);
  // Test wrappers isolate XDG_CACHE_HOME; this cache must survive those wrappers.
  const cacheRoot =
    options.cacheRoot ??
    process.env.HOORSE_TEST_OPENCODE_CACHE ??
    join(homedir(), ".cache/hoorse-test/opencode");
  return { version, cacheRoot, directory: join(cacheRoot, version, target()) };
}

/**
 * A build of the tested version that the host made itself (an AOT build) sits beside the download, with its SHA-256
 * receipt: a test process boots OpenCode in about half the CPU. A CI runner has neither file and downloads as before.
 */
const aotBuild = (directory: string) => join(directory, "opencode-aot");

/**
 * The SHA-256 of the host's own AOT build when installTestOpenCode returns it, else undefined. It downloads nothing:
 * the gate puts it in its job keys, so a switch between the two builds reruns what the other proved.
 */
export async function stagedOpenCode(options: OpenCodeInstallOptions = {}) {
  const aot = aotBuild(cacheLocation(options).directory);
  return (await executable(aot, "sha256"))
    ? (await Bun.file(`${aot}.sha256`).text()).trim()
    : undefined;
}

export async function installTestOpenCode(
  options: OpenCodeInstallOptions = {},
): Promise<OpenCodeBinary> {
  const { version, cacheRoot, directory } = cacheLocation(options);
  const registryURL = options.registryURL ?? REGISTRY;
  const binary = join(directory, "opencode");
  const aot = aotBuild(directory);
  if (await executable(aot, "sha256")) return { binary: aot, version };
  if (await executable(binary)) return { binary, version };
  await mkdir(directory, { recursive: true });
  const lock = `${directory}.lock`;
  const deadline = Date.now() + 180_000;
  while (true) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      if (await executable(binary)) return { binary, version };
      if (Date.now() >= deadline)
        throw new OpenCodeInstallError(`Timed out waiting for OpenCode test cache lock: ${lock}`);
      await setTimeout(50);
    }
  }
  try {
    if (await executable(binary)) return { binary, version };
    const stage = await mkdtemp(join(directory, ".install-"));
    try {
      await download({ ...options, version, cacheRoot, registryURL }, stage, binary);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
    return { binary, version };
  } finally {
    await rmdir(lock);
  }
}

/** Appends the overrides that pin later commands to `installed`; CI jobs load the file. */
export async function exportTestOpenCode(installed: OpenCodeBinary, envFile: string) {
  await appendFile(
    envFile,
    `HOORSE_TEST_OPENCODE_BIN=${installed.binary}\nHOORSE_TEST_OPENCODE_VERSION=${installed.version}\nOPENCODE_DISABLE_AUTOUPDATE=1\n`,
  );
}

// Usage: bun test-utils/opencode-binary.ts [<version>] [--env-file <file>]
//        bun test-utils/opencode-binary.ts --latest-version
if (import.meta.main) {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: { "env-file": { type: "string" }, "latest-version": { type: "boolean" } },
  });
  if (values["latest-version"]) {
    process.stdout.write(`${await latestOpenCodeVersion()}\n`);
  } else {
    const installed = await installTestOpenCode({
      version: positionals[0] ?? TESTED_OPENCODE_VERSION,
    });
    if (values["env-file"]) await exportTestOpenCode(installed, values["env-file"]);
    process.stdout.write(`${installed.binary}\n`);
  }
}
