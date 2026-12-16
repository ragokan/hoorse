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

    const kinds = await Promise.all(
      ["notes.md", "pixel.png", "report.pdf", "blob.dat", "wide.txt"].map(async (relativePath) => {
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

describe("file explorer delete", () => {
  it("deletes a file and a folder with everything in it", async () => {
    const root = await createTempDir("hoorse-entry-delete-");
    await writeFile(path.join(root, "notes.txt"), "notes\n", "utf8");
    await mkdir(path.join(root, "docs", "nested"), { recursive: true });
    await writeFile(path.join(root, "docs", "nested", "plan.md"), "plan\n", "utf8");
    expect(await deleteExplorerEntry({ root, relativePath: "notes.txt" })).toMatchObject({
      status: "ok",
      path: "notes.txt",
    });
    expect(await fs.readdir(root)).toEqual(["docs"]);
    expect(await deleteExplorerEntry({ root, relativePath: "docs" })).toMatchObject({
      status: "ok",
      path: "docs",
    });
    expect(await fs.readdir(root)).toEqual([]);
  });

  it("refuses the project root itself, however it is spelled", async () => {
    const root = await createTempDir("hoorse-entry-delete-root-");
    await writeFile(path.join(root, "keep.txt"), "keep\n", "utf8");
    for (const relativePath of [".", "", "./", "docs/..", root, `${root}/`]) {
      expect(await deleteExplorerEntry({ root, relativePath })).toEqual({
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
      expect(await deleteExplorerEntry({ root, relativePath })).toEqual({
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
      expect(await deleteExplorerEntry({ root, relativePath })).toEqual({
        status: "error",
        error: "Access outside of the folder is not allowed",
      });
    }
    expect(await fs.readdir(outside)).toEqual(["secret.txt"]);
    expect(await deleteExplorerEntry({ root, relativePath: "inside-docs" })).toMatchObject({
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
    expect(await deleteExplorerEntry({ root, relativePath: "bundle" })).toMatchObject({
      status: "ok",
      path: "bundle",
    });
    expect(await fs.readdir(outside)).toEqual(["secret.txt"]);
    await expect(fs.lstat(path.join(root, "bundle"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reports a missing entry without touching the folder", async () => {
    const root = await createTempDir("hoorse-entry-delete-missing-");
    expect(await deleteExplorerEntry({ root, relativePath: "gone.txt" })).toEqual({
      status: "error",
      error: "Requested path does not exist",
    });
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
