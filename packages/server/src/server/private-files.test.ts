import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  fstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createPrivateFileExclusive,
  describePrivatePath,
  ensurePrivateFile,
  ensurePrivateFileAsync,
  observePrivateModeFailures,
  writePrivateFileAtomic,
  type PrivateModeFailure,
} from "./private-files.js";

const roots: string[] = [];
let failures: PrivateModeFailure[] = [];

beforeEach(() => {
  failures = [];
  observePrivateModeFailures((failure) => failures.push(failure));
});
afterEach(() => {
  observePrivateModeFailures(null);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// A chmod through a regular file as if it were a directory fails with ENOTDIR on every platform
// and for every user, root included, and touches nothing that exists. Every test gets its own
// root, so the once-per-path memory never carries over.
function unreachable(name = "child"): string {
  const root = mkdtempSync(path.join(tmpdir(), "private-files-"));
  roots.push(root);
  const file = path.join(root, "file");
  writeFileSync(file, "x");
  return path.join(file, name);
}

describe("a private file whose permissions cannot be restricted", () => {
  test("the async helper records one warning with the path and the error code, then carries on", async () => {
    const target = unreachable();
    await expect(ensurePrivateFileAsync(target)).resolves.toBeUndefined();
    expect(failures).toEqual([
      { target: describePrivatePath(target), errorCode: "ENOTDIR", mode: "0600" },
    ]);
  });

  test("the synchronous twin does the same and does not throw", () => {
    const target = unreachable();
    expect(() => ensurePrivateFile(target)).not.toThrow();
    expect(failures).toEqual([
      { target: describePrivatePath(target), errorCode: "ENOTDIR", mode: "0600" },
    ]);
  });

  test("a path is reported once however often it is retried, and another path is reported on its own", async () => {
    const first = unreachable();
    const second = unreachable();
    await ensurePrivateFileAsync(first);
    ensurePrivateFile(first);
    await ensurePrivateFileAsync(first);
    expect(failures).toHaveLength(1);
    ensurePrivateFile(second);
    expect(failures.map((failure) => failure.target)).toEqual([
      describePrivatePath(first),
      describePrivatePath(second),
    ]);
  });

  test("a file that does not exist exposes nothing and is not a warning", async () => {
    const missing = path.join(mkdtempSync(path.join(tmpdir(), "private-files-")), "absent");
    roots.push(path.dirname(missing));
    await ensurePrivateFileAsync(missing);
    ensurePrivateFile(missing);
    expect(failures).toEqual([]);
  });

  test("an observer that throws cannot make the write fail", () => {
    observePrivateModeFailures(() => {
      throw new Error("observer failed");
    });
    expect(() => ensurePrivateFile(unreachable())).not.toThrow();
  });

  test("with no observer the warning goes to stderr instead of nowhere", () => {
    observePrivateModeFailures(null);
    const write = spyOn(process.stderr, "write").mockImplementation(() => true);
    let lines: unknown[][] = [];
    try {
      ensurePrivateFile(unreachable());
      lines = [...write.mock.calls];
    } finally {
      write.mockRestore();
    }
    expect(lines).toHaveLength(1);
    expect(String(lines[0]?.[0])).toContain("ENOTDIR");
  });
});

describe("a private write that succeeds", () => {
  test("restricts the file and records nothing", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "private-files-"));
    roots.push(root);
    const file = path.join(root, "nested", "secret.json");
    await writePrivateFileAtomic(file, "{}");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(failures).toEqual([]);
  });
});

describe("an exclusive private file", () => {
  /** Records each fsync as file or directory, and whether the file's name existed at the time. */
  async function recordSyncs(target: string, failDirectory = false) {
    const probe = await open(path.join(path.dirname(path.dirname(target)), "probe"), "w");
    const prototype = Object.getPrototypeOf(probe) as { sync(): Promise<void> };
    await probe.close();
    const syncs: { directory: boolean; published: boolean }[] = [];
    const sync = spyOn(prototype, "sync").mockImplementation(async function (this: { fd: number }) {
      const directory = fstatSync(this.fd).isDirectory();
      syncs.push({ directory, published: existsSync(target) });
      if (directory && failDirectory) throw Object.assign(new Error("EINVAL"), { code: "EINVAL" });
    });
    return { syncs, restore: () => sync.mockRestore() };
  }

  // A power loss after the link could otherwise leave the name on an empty file: e2ee-key.json
  // with no key in it.
  test("is on disk before its name exists, and the name is on disk after", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "private-exclusive-"));
    roots.push(root);
    const target = path.join(root, "state", "e2ee-key.json");
    const recorded = await recordSyncs(target);
    try {
      expect(await createPrivateFileExclusive(target, "secret")).toBe(true);
    } finally {
      recorded.restore();
    }
    expect(recorded.syncs).toEqual([
      { directory: false, published: false },
      { directory: true, published: true },
    ]);
    expect(readFileSync(target, "utf8")).toBe("secret");
  });

  test("still publishes on a filesystem that can't sync a directory", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "private-exclusive-"));
    roots.push(root);
    const target = path.join(root, "state", "e2ee-key.json");
    const recorded = await recordSyncs(target, true);
    try {
      expect(await createPrivateFileExclusive(target, "secret")).toBe(true);
    } finally {
      recorded.restore();
    }
    expect(recorded.syncs.map((entry) => entry.directory)).toEqual([false, true]);
    expect(readFileSync(target, "utf8")).toBe("secret");
  });
});

describe("describePrivatePath", () => {
  test("shows a path under the home directory relative to it", () => {
    expect(describePrivatePath("/home/someone/.hoorse/config.json", "/home/someone")).toBe(
      "~/.hoorse/config.json",
    );
    expect(describePrivatePath("/home/someone", "/home/someone")).toBe("~");
  });

  test("leaves a path outside the home directory, including a sibling that shares its prefix, alone", () => {
    expect(describePrivatePath("/home/someone2/.hoorse/x", "/home/someone")).toBe(
      "/home/someone2/.hoorse/x",
    );
    expect(describePrivatePath("/var/lib/hoorse/x", "/home/someone")).toBe("/var/lib/hoorse/x");
  });
});
