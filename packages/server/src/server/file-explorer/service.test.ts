import { appendFile, mkdir, mkdtemp, rm, stat, truncate, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import { describe, expect, it, onTestFinished } from "bun:test";
import {
  createExplorerDirectory,
  deleteExplorerEntry,
  getExplorerFileVersion,
  getDownloadableFileInfo,
  streamExplorerFile,
  type FileExplorerFileStream,
  type ReadFileParams,
} from "./service.js";
import { realpath, symlink } from "node:fs/promises";
import { trashDeletionAvailable, type FileDeleteEnvironment } from "./trash.js";
import { listFolderDirectory, type ListFolder } from "./native-list.js";

interface StreamedFile extends Omit<FileExplorerFileStream, "chunks"> {
  bytes: Buffer;
}

async function readStreamedFile(params: ReadFileParams): Promise<StreamedFile> {
  let result: StreamedFile | undefined;
  await streamExplorerFile(params, async ({ chunks, ...file }) => {
    const buffers: Uint8Array[] = [];
    for await (const chunk of chunks) buffers.push(chunk);
    result = { ...file, bytes: Buffer.concat(buffers) };
  });
  if (!result) throw new Error("Expected a streamed file");
  return result;
}

async function createHomeTempDir(prefix: string): Promise<string> {
  return removeAfterTest(await mkdtemp(path.join(os.homedir(), prefix)));
}

async function createTempDir(prefix: string): Promise<string> {
  return removeAfterTest(await mkdtemp(path.join(os.tmpdir(), prefix)));
}

function removeAfterTest(root: string): string {
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

describe("file explorer service", () => {
  it("classifies a file version from its extension and first bytes", async () => {
    const root = await createTempDir("hoorse-file-version-kind-");
    await writeFile(path.join(root, "notes.md"), "# Notes\n", "utf8");
    await writeFile(path.join(root, "pixel.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(path.join(root, "report.pdf"), "%PDF-1.4\n", "utf8");
    await writeFile(path.join(root, "blob.dat"), Buffer.from([0x00, 0x01, 0x02]));
    // A multi-byte character split by the sample boundary is still text.
    await writeFile(path.join(root, "wide.txt"), `${"a".repeat(8191)}é tail`, "utf8");
    // Bytes that are not UTF-8, mostly control bytes, and colour codes in a log: only the colour codes are text.
    await writeFile(path.join(root, "latin1.txt"), Buffer.from("caf\xe9 au lait", "latin1"));
    await writeFile(path.join(root, "control.txt"), `${"\x01".repeat(4)}${"a".repeat(6)}`);
    await writeFile(path.join(root, "ansi.log"), "\x1b[31merror\x1b[0m: something failed\n");

    const kinds = await Promise.all(
      [
        "notes.md",
        "pixel.png",
        "report.pdf",
        "blob.dat",
        "wide.txt",
        "latin1.txt",
        "control.txt",
        "ansi.log",
      ].map(async (relativePath) => {
        const version = await getExplorerFileVersion({ root, relativePath });
        return version.status === "ready" ? [version.kind, version.mimeType] : version.status;
      }),
    );

    expect(kinds).toEqual([
      ["text", "text/plain"],
      ["image", "image/png"],
      ["binary", "application/pdf"],
      ["binary", "application/octet-stream"],
      ["text", "text/plain"],
      ["binary", "application/octet-stream"],
      ["binary", "application/octet-stream"],
      ["text", "text/plain"],
    ]);
  });

  it("classifies files with null bytes as binary", async () => {
    const root = await createTempDir("hoorse-file-explorer-");

    const filePath = path.join(root, "blob.weird");
    await writeFile(filePath, Buffer.from([0x48, 0x65, 0x00, 0x6c, 0x6f]));

    const result = await readStreamedFile({
      root,
      relativePath: "blob.weird",
    });

    expect(result.kind).toBe("binary");
    expect(result.encoding).toBe("binary");
    expect(result.bytes).toEqual(Buffer.from([0x48, 0x65, 0x00, 0x6c, 0x6f]));
    expect(result.mimeType).toBe("application/octet-stream");
  });

  it("rejects a stream over maxBytes before sniffing or consuming it", async () => {
    const root = await createTempDir("hoorse-file-stream-max-bytes-");
    await writeFile(path.join(root, "notes.txt"), "hello world");
    let consumed = false;

    await expect(
      streamExplorerFile({ root, relativePath: "notes.txt", maxBytes: 5 }, async () => {
        consumed = true;
      }),
    ).rejects.toThrow("File is too large to display");
    expect(consumed).toBe(false);
  });

  it("fails a stream when the file grows after its revision is advertised", async () => {
    const root = await createTempDir("hoorse-file-stream-growth-");

    const filePath = path.join(root, "growing.log");
    const initial = Buffer.alloc(300 * 1024, 0x61);
    await writeFile(filePath, initial);
    await expect(
      streamExplorerFile({ root, relativePath: "growing.log" }, async (file) => {
        await appendFile(filePath, Buffer.alloc(300 * 1024, 0x62));
        for await (const _chunk of file.chunks) {
          // Consume through the advertised prefix before validating the revision.
        }
      }),
    ).rejects.toThrow("File changed during transfer");
  });

  it("fails a stream when the file shrinks below its advertised size", async () => {
    const root = await createTempDir("hoorse-file-stream-truncate-");

    const filePath = path.join(root, "shrinking.log");
    await writeFile(filePath, Buffer.alloc(300 * 1024, 0x61));

    await expect(
      streamExplorerFile({ root, relativePath: "shrinking.log" }, async (file) => {
        await truncate(filePath, 100 * 1024);
        for await (const _chunk of file.chunks) {
          // Consume until the stream detects the premature EOF.
        }
      }),
    ).rejects.toThrow("File changed during transfer");
  });

  it("fails a stream when the file is overwritten in place", async () => {
    const root = await createTempDir("hoorse-file-stream-overwrite-");

    const filePath = path.join(root, "changing.log");
    const initial = Buffer.alloc(600 * 1024, 0x61);
    await writeFile(filePath, initial);

    await expect(
      streamExplorerFile({ root, relativePath: "changing.log" }, async (file) => {
        let chunkIndex = 0;
        for await (const _chunk of file.chunks) {
          chunkIndex += 1;
          if (chunkIndex === 1) {
            const replacement = Buffer.alloc(initial.byteLength, 0x62);
            await writeFile(filePath, replacement);
          }
        }
      }),
    ).rejects.toThrow("File changed during transfer");
  });

  it.each<[string, string, Buffer, StreamedFile["kind"], StreamedFile["encoding"]]>([
    [
      "classifies sampled text when UTF-8 crosses the sample boundary",
      "sample.txt",
      Buffer.concat([Buffer.alloc(8191, 0x61), Buffer.from("€"), Buffer.from("z")]),
      "text",
      "utf-8",
    ],
    [
      "rejects incomplete UTF-8 when the whole file was sampled",
      "invalid.txt",
      Buffer.from([0x61, 0xe2, 0x82]),
      "binary",
      "binary",
    ],
    [
      "detects binary bytes beyond the initial classification block",
      "late-binary.unknown",
      Buffer.concat([Buffer.alloc(8192, 0x61), Buffer.from([0xff])]),
      "binary",
      "binary",
    ],
  ])("%s", async (_title, fileName, content, kind, encoding) => {
    const root = await createTempDir("hoorse-file-stream-classification-");
    await writeFile(path.join(root, fileName), content);

    const file = await readStreamedFile({ root, relativePath: fileName });

    expect(file.kind).toBe(kind);
    expect(file.encoding).toBe(encoding);
  });

  it("expands a ~ prefix in relative paths against the user home directory", async () => {
    const root = await createHomeTempDir(".hoorse-file-explorer-home-");

    const filePath = path.join(root, "sample.txt");
    await writeFile(filePath, "hello from home\n", "utf-8");

    const tildePath = `~/${path.relative(os.homedir(), filePath)}`;
    const result = await readStreamedFile({
      root,
      relativePath: tildePath,
    });

    expect(result.kind).toBe("text");
    expect(result.bytes.toString("utf8")).toBe("hello from home\n");
  });

  it("allows home to be the scoped root for tilde file previews", async () => {
    const root = await createHomeTempDir(".hoorse-file-explorer-home-root-");

    const filePath = path.join(root, "sample.txt");
    await writeFile(filePath, "hello from home root\n", "utf-8");

    const tildePath = `~/${path.relative(os.homedir(), filePath)}`;
    const result = await readStreamedFile({
      root: "~",
      relativePath: tildePath,
    });

    expect(result.kind).toBe("text");
    expect(result.path).toBe(path.relative(os.homedir(), filePath).split(path.sep).join("/"));
    expect(result.bytes.toString("utf8")).toBe("hello from home root\n");
  });

  it("rejects ~-prefixed paths that resolve outside the folder", async () => {
    const root = await createTempDir("hoorse-file-explorer-outside-home-");

    await expect(
      readStreamedFile({
        root,
        relativePath: "~/some/file.txt",
      }),
    ).rejects.toThrow("Access outside of the folder is not allowed");
  });

  it("creates directories, refusing duplicates and separator names", async () => {
    const root = await createTempDir("hoorse-entry-create-");
    const dir = await createExplorerDirectory({ root, parentPath: ".", name: "docs" });
    expect(dir).toEqual({ status: "ok", path: "docs" });
    expect((await stat(path.join(root, "docs"))).isDirectory()).toBe(true);
    const nested = await createExplorerDirectory({ root, parentPath: "docs", name: "guide" });
    expect(nested).toEqual({ status: "ok", path: "docs/guide" });

    const duplicate = await createExplorerDirectory({ root, parentPath: ".", name: "docs" });
    expect(duplicate.status).toBe("error");

    const traversal = await createExplorerDirectory({ root, parentPath: ".", name: "../escape" });
    expect(traversal.status).toBe("error");
  });

  it("reports a too-long directory name without its raw path and allows a shorter retry", async () => {
    const root = await createTempDir("hoorse-entry-long-name-");
    const result = await createExplorerDirectory({ root, parentPath: ".", name: "L".repeat(300) });
    expect(result).toEqual({
      status: "error",
      error: "The file or folder name is too long. Use a shorter name.",
    });
    expect(await fs.readdir(root)).toEqual([]);
    expect(await createExplorerDirectory({ root, parentPath: ".", name: "short-name" })).toEqual({
      status: "ok",
      path: "short-name",
    });
  });
});

/** No platform Trash command: these tests cover the permanent delete fallback. */
const PERMANENT: FileDeleteEnvironment = { platform: "win32" };

describe("file explorer delete", () => {
  it("deletes a file and a folder with everything in it", async () => {
    const root = await createTempDir("hoorse-entry-delete-");
    await writeFile(path.join(root, "notes.txt"), "notes\n", "utf8");
    await mkdir(path.join(root, "docs", "nested"), { recursive: true });
    await writeFile(path.join(root, "docs", "nested", "plan.md"), "plan\n", "utf8");
    expect(await deleteExplorerEntry({ root, relativePath: "notes.txt" }, PERMANENT)).toMatchObject(
      {
        status: "ok",
        path: "notes.txt",
      },
    );
    expect(await fs.readdir(root)).toEqual(["docs"]);
    expect(await deleteExplorerEntry({ root, relativePath: "docs" }, PERMANENT)).toMatchObject({
      status: "ok",
      path: "docs",
    });
    expect(await fs.readdir(root)).toEqual([]);
  });

  it("refuses the project root itself, however it is spelled", async () => {
    const root = await createTempDir("hoorse-entry-delete-root-");
    await writeFile(path.join(root, "keep.txt"), "keep\n", "utf8");
    for (const relativePath of [".", "", "./", "docs/..", root, `${root}/`]) {
      expect(await deleteExplorerEntry({ root, relativePath }, PERMANENT)).toEqual({
        status: "error",
        error: "Cannot delete the project root",
      });
    }
    expect(await fs.readdir(root)).toEqual(["keep.txt"]);
  });

  it("refuses paths outside the project root and leaves them alone", async () => {
    const directory = await createTempDir("hoorse-entry-delete-outside-");
    const root = path.join(directory, "workspace");
    const outside = path.join(directory, "workspace-sibling");
    await mkdir(root);
    await mkdir(outside);
    await writeFile(path.join(root, "keep.txt"), "keep\n", "utf8");
    await writeFile(path.join(outside, "secret.txt"), "secret\n", "utf8");
    for (const relativePath of [
      "../workspace-sibling/secret.txt",
      path.join(outside, "secret.txt"),
      "../workspace-sibling",
    ]) {
      expect(await deleteExplorerEntry({ root, relativePath }, PERMANENT)).toEqual({
        status: "error",
        error: "Access outside of the folder is not allowed",
      });
    }
    expect(await fs.readdir(root)).toEqual(["keep.txt"]);
    expect(await fs.readdir(outside)).toEqual(["secret.txt"]);
  });

  it("refuses symlink escapes; an inside link removes only the link", async () => {
    const directory = await createTempDir("hoorse-entry-delete-symlink-");
    const root = path.join(directory, "workspace");
    const outside = path.join(directory, "outside");
    await mkdir(path.join(root, "docs"), { recursive: true });
    await mkdir(outside);
    await writeFile(path.join(root, "docs", "plan.md"), "plan\n", "utf8");
    await writeFile(path.join(outside, "secret.txt"), "secret\n", "utf8");
    await symlink(outside, path.join(root, "outside-dir"));
    await symlink(path.join(outside, "secret.txt"), path.join(root, "outside-file.txt"));
    await symlink("docs", path.join(root, "inside-docs"));
    for (const relativePath of ["outside-dir", "outside-dir/secret.txt", "outside-file.txt"]) {
      expect(await deleteExplorerEntry({ root, relativePath }, PERMANENT)).toEqual({
        status: "error",
        error: "Access outside of the folder is not allowed",
      });
    }
    expect(await fs.readdir(outside)).toEqual(["secret.txt"]);
    expect(
      await deleteExplorerEntry({ root, relativePath: "inside-docs" }, PERMANENT),
    ).toMatchObject({
      status: "ok",
      path: "inside-docs",
    });
    expect(await fs.readFile(path.join(root, "docs", "plan.md"), "utf8")).toBe("plan\n");
    await expect(fs.lstat(path.join(root, "inside-docs"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    // Deleting a folder removes a symlink inside it as a link; its outside target stays.
    await mkdir(path.join(root, "bundle"));
    await symlink(outside, path.join(root, "bundle", "escape"));
    expect(await deleteExplorerEntry({ root, relativePath: "bundle" }, PERMANENT)).toMatchObject({
      status: "ok",
      path: "bundle",
    });
    expect(await fs.readdir(outside)).toEqual(["secret.txt"]);
    await expect(fs.lstat(path.join(root, "bundle"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("removes a broken link itself, wherever it points", async () => {
    const root = await createTempDir("hoorse-entry-delete-broken-link-");
    await writeFile(path.join(root, "keep.txt"), "keep\n", "utf8");
    const links = {
      missing: "gone.txt",
      "missing-outside": path.join(os.tmpdir(), "hoorse-no-such-target"),
      "under-a-file": "keep.txt/child",
      loop: "loop",
    };
    for (const [name, target] of Object.entries(links))
      await symlink(target, path.join(root, name));

    for (const relativePath of Object.keys(links))
      expect(await deleteExplorerEntry({ root, relativePath }, PERMANENT)).toMatchObject({
        status: "ok",
        path: relativePath,
      });

    expect(await fs.readdir(root)).toEqual(["keep.txt"]);
  });

  it("reports a missing entry without touching the folder", async () => {
    const root = await createTempDir("hoorse-entry-delete-missing-");
    expect(await deleteExplorerEntry({ root, relativePath: "gone.txt" }, PERMANENT)).toEqual({
      status: "error",
      error: "Requested path does not exist",
    });
  });
});

describe("file explorer names with spaces", () => {
  // Trimming a requested name points it at its sibling, which Delete then removes.
  it("reads, lists and deletes the entry named, never its trimmed sibling", async () => {
    const root = await createTempDir("hoorse-entry-spaces-");
    const names = ["notes.txt", "notes.txt ", " notes.txt"];
    for (const name of names) await writeFile(path.join(root, name), `[${name}]`);
    for (const folder of ["docs", "docs ", " docs"]) {
      await mkdir(path.join(root, folder));
      await writeFile(path.join(root, folder, `in${folder}.md`), folder);
    }
    const list: ListFolder = async ({ directory, path: listed }) =>
      (await fs.readdir(path.join(directory, listed))).map((name) => ({
        path: `${listed}/${name}`,
        type: "file",
      }));

    for (const name of names) {
      const streamed = await readStreamedFile({ root, relativePath: name });
      expect([streamed.path, streamed.bytes.toString()]).toEqual([name, `[${name}]`]);
      expect(await getExplorerFileVersion({ root, relativePath: name })).toMatchObject({
        status: "ready",
        path: name,
        size: name.length + 2,
      });
      // An absolute path is an entry path too.
      expect(
        await getDownloadableFileInfo({ root, relativePath: path.join(root, name) }),
      ).toMatchObject({ path: name, fileName: name });
    }
    for (const folder of ["docs ", " docs"]) {
      const listing = await listFolderDirectory(list, root, folder);
      expect(listing.entries.map((entry) => entry.path)).toEqual([`${folder}/in${folder}.md`]);
    }

    for (const relativePath of ["notes.txt ", " notes.txt", "docs ", " docs"])
      expect(await deleteExplorerEntry({ root, relativePath }, PERMANENT)).toMatchObject({
        status: "ok",
        path: relativePath,
      });
    expect((await fs.readdir(root)).sort()).toEqual(["docs", "notes.txt"]);
  });
});

describe("file explorer delete to Trash", () => {
  const MAC: FileDeleteEnvironment = {
    platform: "darwin",
    isExecutable: (candidate) => candidate === "/usr/bin/trash",
  };

  it("reports whether the platform's Trash command is available", async () => {
    expect(
      await trashDeletionAvailable({
        platform: "darwin",
        isExecutable: (candidate) => candidate === "/usr/bin/trash",
      }),
    ).toBe(true);
    expect(await trashDeletionAvailable({ platform: "darwin", isExecutable: () => false })).toBe(
      false,
    );
    expect(
      await trashDeletionAvailable({
        platform: "linux",
        findOnPath: (name) => (name === "gio" ? "/usr/bin/gio" : null),
      }),
    ).toBe(true);
    expect(await trashDeletionAvailable({ platform: "linux", findOnPath: () => null })).toBe(false);
    expect(await trashDeletionAvailable({ platform: "win32" })).toBe(false);
  });

  it("moves files and folders with macOS /usr/bin/trash, one resolved path argument each", async () => {
    const root = await createTempDir("hoorse-entry-trash-mac-");
    const trashDir = await createTempDir("hoorse-entry-trash-mac-bin-");
    await writeFile(path.join(root, "notes.txt"), "notes\n", "utf8");
    await mkdir(path.join(root, "docs"));
    await writeFile(path.join(root, "docs", "plan.md"), "plan\n", "utf8");
    const canonicalRoot = await fs.realpath(root);
    const calls: Array<{ executable: string; args: string[] }> = [];
    const environment: FileDeleteEnvironment = {
      ...MAC,
      runCommand: async (executable, args) => {
        calls.push({ executable, args });
        const target = args[0];
        await fs.rename(target, path.join(trashDir, path.basename(target)));
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };
    const notes = path.join(canonicalRoot, "notes.txt");
    expect(await deleteExplorerEntry({ root, relativePath: "notes.txt" }, environment)).toEqual({
      status: "ok",
      path: "notes.txt",
      absolutePath: notes,
    });
    const docs = path.join(canonicalRoot, "docs");
    expect(await deleteExplorerEntry({ root, relativePath: "docs" }, environment)).toEqual({
      status: "ok",
      path: "docs",
      absolutePath: docs,
    });
    expect(calls).toEqual([
      { executable: "/usr/bin/trash", args: [notes] },
      { executable: "/usr/bin/trash", args: [docs] },
    ]);
    expect(await fs.readdir(root)).toEqual([]);
    expect((await fs.readdir(trashDir)).sort()).toEqual(["docs", "notes.txt"]);
  });

  it("moves entries with gio trash on Linux when gio is on PATH", async () => {
    const root = await createTempDir("hoorse-entry-trash-linux-");
    const trashDir = await createTempDir("hoorse-entry-trash-linux-bin-");
    await writeFile(path.join(root, "notes.txt"), "notes\n", "utf8");
    const target = path.join(await fs.realpath(root), "notes.txt");
    const looked: string[] = [];
    const calls: Array<{ executable: string; args: string[] }> = [];
    const environment: FileDeleteEnvironment = {
      platform: "linux",
      findOnPath: (name) => {
        looked.push(name);
        return name === "gio" ? "/usr/bin/gio" : null;
      },
      runCommand: async (executable, args) => {
        calls.push({ executable, args });
        const moved = args[1];
        await fs.rename(moved, path.join(trashDir, path.basename(moved)));
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };
    expect(
      await deleteExplorerEntry({ root, relativePath: "notes.txt" }, environment),
    ).toMatchObject({ status: "ok", absolutePath: target });
    expect(looked).toEqual(["gio"]);
    expect(calls).toEqual([{ executable: "/usr/bin/gio", args: ["trash", target] }]);
    expect(await fs.readdir(root)).toEqual([]);
    expect(await fs.readdir(trashDir)).toEqual(["notes.txt"]);
  });

  it("runs the resolved gio command without a shell, preserving a path with spaces", async () => {
    const root = await createTempDir("hoorse-entry-trash-script-");
    const binDir = await createTempDir("hoorse-entry-trash-script-bin-");
    const gio = path.join(binDir, "gio");
    const argsPath = path.join(binDir, "args");
    const scriptTrash = path.join(binDir, "trash");
    await fs.mkdir(scriptTrash);
    await fs.writeFile(
      gio,
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsPath}"\nmv "$2" "${scriptTrash}/"\n`,
      "utf8",
    );
    await fs.chmod(gio, 0o755);
    await writeFile(path.join(root, "notes with space.txt"), "notes\n", "utf8");
    const target = path.join(await fs.realpath(root), "notes with space.txt");
    const environment: FileDeleteEnvironment = {
      platform: "linux",
      findOnPath: (name) => (name === "gio" ? gio : null),
    };
    expect(
      await deleteExplorerEntry({ root, relativePath: "notes with space.txt" }, environment),
    ).toMatchObject({ status: "ok", absolutePath: target });
    expect(await fs.readFile(argsPath, "utf8")).toBe(`trash\n${target}\n`);
    expect(await fs.readdir(root)).toEqual([]);
    expect(await fs.readdir(scriptTrash)).toEqual(["notes with space.txt"]);
  });

  it("deletes permanently when no Trash command is available, without running a command", async () => {
    const root = await createTempDir("hoorse-entry-trash-fallback-");
    let ran = 0;
    const runCommand = async () => {
      ran++;
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    await writeFile(path.join(root, "mac.txt"), "mac\n", "utf8");
    expect(
      await deleteExplorerEntry(
        { root, relativePath: "mac.txt" },
        { platform: "darwin", isExecutable: () => false, runCommand },
      ),
    ).toMatchObject({ status: "ok", path: "mac.txt" });
    await writeFile(path.join(root, "linux.txt"), "linux\n", "utf8");
    expect(
      await deleteExplorerEntry(
        { root, relativePath: "linux.txt" },
        { platform: "linux", findOnPath: () => null, runCommand },
      ),
    ).toMatchObject({ status: "ok", path: "linux.txt" });
    expect(ran).toBe(0);
    expect(await fs.readdir(root)).toEqual([]);
  });

  it("runs every guard before the Trash command", async () => {
    const directory = await createTempDir("hoorse-entry-trash-guards-");
    const root = path.join(directory, "workspace");
    const outside = path.join(directory, "outside");
    await mkdir(root);
    await mkdir(outside);
    await writeFile(path.join(root, "keep.txt"), "keep\n", "utf8");
    await writeFile(path.join(outside, "secret.txt"), "secret\n", "utf8");
    await symlink(outside, path.join(root, "outside-link"));
    let calls = 0;
    const environment: FileDeleteEnvironment = {
      ...MAC,
      runCommand: async () => {
        calls++;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };
    for (const relativePath of [
      ".",
      "../outside/secret.txt",
      path.join(outside, "secret.txt"),
      "outside-link",
      "outside-link/secret.txt",
      "gone.txt",
    ]) {
      expect((await deleteExplorerEntry({ root, relativePath }, environment)).status).toBe("error");
    }
    expect(calls).toBe(0);
    expect(await fs.readFile(path.join(root, "keep.txt"), "utf8")).toBe("keep\n");
    expect(await fs.readFile(path.join(outside, "secret.txt"), "utf8")).toBe("secret\n");
  });

  it("reports a failed Trash command and deletes nothing, never falling back permanently", async () => {
    const root = await createTempDir("hoorse-entry-trash-failure-");
    await writeFile(path.join(root, "keep.txt"), "keep\n", "utf8");
    let calls = 0;
    const failing: FileDeleteEnvironment = {
      ...MAC,
      runCommand: async () => {
        calls++;
        return { exitCode: 1, stdout: "", stderr: "trash: Permission denied\n" };
      },
    };
    expect(await deleteExplorerEntry({ root, relativePath: "keep.txt" }, failing)).toEqual({
      status: "error",
      error: "trash: Permission denied",
    });
    expect(calls).toBe(1);
    expect(await fs.readFile(path.join(root, "keep.txt"), "utf8")).toBe("keep\n");

    const throwing: FileDeleteEnvironment = {
      ...MAC,
      runCommand: async () => {
        throw new Error("spawn /usr/bin/trash ENOENT");
      },
    };
    expect(await deleteExplorerEntry({ root, relativePath: "keep.txt" }, throwing)).toEqual({
      status: "error",
      error: "spawn /usr/bin/trash ENOENT",
    });
    expect(await fs.readFile(path.join(root, "keep.txt"), "utf8")).toBe("keep\n");
  });
});

describe("service POSIX-only", () => {
  it("uses canonical paths for downloadable symlink targets inside the folder", async () => {
    const root = await createTempDir("hoorse-file-explorer-");

    const target = path.join(root, "safe.txt");
    const link = path.join(root, "safe-link.txt");
    await writeFile(target, "safe\n", "utf-8");
    await symlink("safe.txt", link);

    const file = await readStreamedFile({
      root,
      relativePath: "safe-link.txt",
    });
    const info = await getDownloadableFileInfo({
      root,
      relativePath: "safe-link.txt",
    });

    expect(file.path).toBe("safe-link.txt");
    expect(file.bytes.toString("utf8")).toBe("safe\n");
    expect(info.path).toBe("safe-link.txt");
    expect(info.fileName).toBe("safe-link.txt");
    expect(info.absolutePath).toBe(await realpath(target));
  });
});
