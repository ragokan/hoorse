import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, mock, vi } from "bun:test";

type FileUploadStore = import("./index.js").FileUploadStore;

import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@hoorse/protocol/binary-frames/index";

const actualFs = await import("node:fs/promises");
const actualOpen = actualFs.open;
const actualAppendFile = actualFs.appendFile;
const actualWriteFile = actualFs.writeFile;
const actualMkdir = actualFs.mkdir;
const actualRm = actualFs.rm;
let writeOperations = 0;
let openOperations = 0;
await mock.module("node:fs/promises", () => ({
  ...actualFs,
  mkdir: actualMkdir,
  rm: actualRm,
  open: async (...args: Parameters<typeof actualOpen>) => {
    writeOperations += 1;
    openOperations += 1;
    return actualOpen(...args);
  },
  appendFile: async (...args: Parameters<typeof actualAppendFile>) => {
    writeOperations += 1;
    return actualAppendFile(...args);
  },
  writeFile: async (...args: Parameters<typeof actualWriteFile>) => {
    writeOperations += 1;
    return actualWriteFile(...args);
  },
}));
const { FileUploadStore } = await import("./index.js");

const tempDirs: string[] = [];

describe("file uploads", () => {
  afterEach(() => {
    vi.useRealTimers();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stores chunked upload bytes and returns an uploaded-file attachment", async () => {
    const hoorseHome = makeHoorseHome();
    const uploads = new FileUploadStore({ hoorseHome });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-upload",
    });
    await expect(uploads.receiveFrame(uploadBegins("req-upload"))).resolves.toBeNull();
    await expect(uploads.receiveFrame(uploadChunk("req-upload", "hello"))).resolves.toBeNull();
    await expect(uploads.receiveFrame(uploadChunk("req-upload", " world"))).resolves.toBeNull();

    const path = uploadedPath(hoorseHome, "notes.txt");
    await expect(uploads.receiveFrame(uploadEnds("req-upload"))).resolves.toEqual({
      type: "file.upload.response",
      payload: {
        requestId: "req-upload",
        file: {
          type: "uploaded_file",
          id: expect.any(String),
          fileName: "notes.txt",
          mimeType: "text/plain",
          size: 11,
          path,
        },
        error: null,
      },
    });
    expect(readFileSync(path, "utf8")).toBe("hello world");
  });

  it("keeps the original file name for non-ASCII and punctuated names", async () => {
    const uploads = new FileUploadStore({ hoorseHome: makeHoorseHome() });

    for (const fileName of [
      "2026年9月绩效计划表.xlsx",
      "테스트 파일 (1).xlsx",
      "résumé [final] & notes, v2.pdf",
      "cafe\u0301 हिंदी.txt",
    ]) {
      const file = await uploadNamed(uploads, fileName);
      expect(file?.fileName).toBe(fileName);
      expect(basename(file!.path)).toBe(fileName);
      expect(readFileSync(file!.path, "utf8")).toBe("hello world");
    }
  });

  it("replaces path separators, control characters, and characters Windows rejects", async () => {
    const uploads = new FileUploadStore({ hoorseHome: makeHoorseHome() });

    await expect(uploadNamed(uploads, "../../etc/passwd")).resolves.toMatchObject({
      fileName: "passwd",
    });
    const backslashed = await uploadNamed(uploads, "dir\\name.txt");
    expect(backslashed?.fileName).not.toContain("\\");
    expect(backslashed?.fileName).toMatch(/name\.txt$/);
    await expect(uploadNamed(uploads, 'a<b>:"c|?*.txt')).resolves.toMatchObject({
      fileName: "a_b___c___.txt",
    });
    await expect(uploadNamed(uploads, "line\nbreak.txt")).resolves.toMatchObject({
      fileName: "line_break.txt",
    });
  });

  it("shortens a long non-ASCII name to the file system limit and keeps its extension", async () => {
    const uploads = new FileUploadStore({ hoorseHome: makeHoorseHome() });

    const file = await uploadNamed(uploads, `${"绩".repeat(100)}.xlsx`);

    expect(file?.fileName).toBe(`${"绩".repeat(83)}.xlsx`);
    expect(Buffer.byteLength(file!.fileName)).toBeLessThanOrEqual(255);
    expect(readFileSync(file!.path, "utf8")).toBe("hello world");
  });

  it("rejects chunks beyond the declared size and removes the partial file", async () => {
    const hoorseHome = makeHoorseHome();
    const uploads = new FileUploadStore({ hoorseHome });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 5,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-overflow",
    });
    await expect(uploads.receiveFrame(uploadBegins("req-overflow"))).resolves.toBeNull();

    const path = uploadedPath(hoorseHome, "notes.txt");
    const uploadDir = dirname(path);
    await expect(uploads.receiveFrame(uploadChunk("req-overflow", "hello!"))).resolves.toEqual({
      type: "file.upload.response",
      payload: {
        requestId: "req-overflow",
        file: null,
        error: "Upload exceeded declared size: expected 5, received 6.",
      },
    });
    expect(existsSync(path)).toBe(false);
    expect(existsSync(uploadDir)).toBe(false);
  });

  it("answers an upload that ends short as a size mismatch and leaves no file", async () => {
    const hoorseHome = makeHoorseHome();
    const uploads = new FileUploadStore({ hoorseHome });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-short",
    });
    await expect(uploads.receiveFrame(uploadBegins("req-short"))).resolves.toBeNull();
    await expect(uploads.receiveFrame(uploadChunk("req-short", "hello"))).resolves.toBeNull();

    const path = uploadedPath(hoorseHome, "notes.txt");
    await expect(uploads.receiveFrame(uploadEnds("req-short"))).resolves.toEqual({
      type: "file.upload.response",
      payload: {
        requestId: "req-short",
        file: null,
        error: "Upload size mismatch: expected 11, received 5.",
      },
    });
    expect(existsSync(dirname(path))).toBe(false);
    // The upload is over: a late frame for it is ignored.
    await expect(uploads.receiveFrame(uploadChunk("req-short", " world"))).resolves.toBeNull();
  });

  it("refuses a chunk that arrives before the file begins and leaves nothing on disk", async () => {
    const hoorseHome = makeHoorseHome();
    const uploads = new FileUploadStore({ hoorseHome });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 5,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-early",
    });
    await expect(uploads.receiveFrame(uploadChunk("req-early", "hello"))).resolves.toEqual({
      type: "file.upload.response",
      payload: {
        requestId: "req-early",
        file: null,
        error: "Upload chunks arrived before file begin.",
      },
    });
    expect(existsSync(join(hoorseHome, "uploads"))).toBe(false);
    // Frames for a request nobody began are ignored, not answered.
    await expect(uploads.receiveFrame(uploadChunk("req-unknown", "hello"))).resolves.toBeNull();
  });

  it("refuses an end before the file begins, and a second begin", async () => {
    const hoorseHome = makeHoorseHome();
    const uploads = new FileUploadStore({ hoorseHome });
    const begin = (requestId: string, size: number) =>
      uploads.beginUpload({
        type: "file.upload.request",
        fileName: "notes.txt",
        mimeType: "text/plain",
        size,
        modifiedAt: "2026-05-02T00:00:00.000Z",
        requestId,
      });
    const refusal = (error: string) => ({ payload: { file: null, error } });

    // An empty file passes the size check, so only the order says nothing was written.
    begin("req-no-begin", 0);
    await expect(uploads.receiveFrame(uploadEnds("req-no-begin"))).resolves.toMatchObject(
      refusal("Upload ended before file begin."),
    );

    begin("req-twice", 4);
    await uploads.receiveFrame(uploadBegins("req-twice"));
    await uploads.receiveFrame(uploadChunk("req-twice", "ab"));
    await expect(uploads.receiveFrame(uploadBegins("req-twice"))).resolves.toMatchObject(
      refusal("Upload began twice."),
    );
    await expect(uploads.receiveFrame(uploadChunk("req-twice", "cd"))).resolves.toBeNull();
    expect(readdirSync(join(hoorseHome, "uploads"))).toEqual([]);
  });

  it("preserves chunk order when frames arrive before earlier disk writes finish", async () => {
    const hoorseHome = makeHoorseHome();
    const uploads = new FileUploadStore({ hoorseHome });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-queued",
    });

    const results = await Promise.all([
      uploads.receiveFrame(uploadBegins("req-queued")),
      uploads.receiveFrame(uploadChunk("req-queued", "hello")),
      uploads.receiveFrame(uploadChunk("req-queued", " world")),
      uploads.receiveFrame(uploadEnds("req-queued")),
    ]);

    expect(results.slice(0, 3)).toEqual([null, null, null]);
    expect(results[3]?.payload.error).toBeNull();
    expect(readFileSync(uploadedPath(hoorseHome, "notes.txt"), "utf8")).toBe("hello world");
  });

  it("replaces duplicate upload starts without letting the old stale timeout evict the replacement", async () => {
    vi.useFakeTimers();

    const hoorseHome = makeHoorseHome();
    const uploads = new FileUploadStore({ hoorseHome, staleUploadTimeoutMs: 50 });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "old.txt",
      mimeType: "text/plain",
      size: 3,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-duplicate",
    });
    await expect(uploads.receiveFrame(uploadBegins("req-duplicate"))).resolves.toBeNull();
    await expect(uploads.receiveFrame(uploadChunk("req-duplicate", "old"))).resolves.toBeNull();

    await vi.advanceTimersByTimeAsync(25);
    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "new.txt",
      mimeType: "text/plain",
      size: 3,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-duplicate",
    });
    await vi.advanceTimersByTimeAsync(30);

    await expect(uploads.receiveFrame(uploadBegins("req-duplicate"))).resolves.toBeNull();
    await expect(uploads.receiveFrame(uploadChunk("req-duplicate", "new"))).resolves.toBeNull();
    const path = uploadedPath(hoorseHome, "new.txt");
    await expect(uploads.receiveFrame(uploadEnds("req-duplicate"))).resolves.toEqual({
      type: "file.upload.response",
      payload: {
        requestId: "req-duplicate",
        file: {
          type: "uploaded_file",
          id: expect.any(String),
          fileName: "new.txt",
          mimeType: "text/plain",
          size: 3,
          path,
        },
        error: null,
      },
    });
    expect(readFileSync(path, "utf8")).toBe("new");
  });

  it("uses one write handle and one stale timer across chunks", async () => {
    vi.useFakeTimers();
    const hoorseHome = makeHoorseHome();
    const uploads = new FileUploadStore({ hoorseHome, staleUploadTimeoutMs: 60_000 });
    const chunks = ["one", "two", "three", "four", "five", "six", "seven", "eight"];
    const content = chunks.join("");
    writeOperations = 0;
    openOperations = 0;
    const timeout = vi.spyOn(globalThis, "setTimeout");
    try {
      uploads.beginUpload({
        type: "file.upload.request",
        fileName: "chunks.txt",
        mimeType: "text/plain",
        size: content.length,
        modifiedAt: "2026-05-02T00:00:00.000Z",
        requestId: "req-many-chunks",
      });
      await expect(uploads.receiveFrame(uploadBegins("req-many-chunks"))).resolves.toBeNull();
      for (const chunk of chunks) {
        await expect(
          uploads.receiveFrame(uploadChunk("req-many-chunks", chunk)),
        ).resolves.toBeNull();
      }
      const result = await uploads.receiveFrame(uploadEnds("req-many-chunks"));
      expect(result?.payload.error).toBeNull();
      expect(timeout).toHaveBeenCalledTimes(1);
    } finally {
      timeout.mockRestore();
    }
    expect(writeOperations).toBe(1);
    expect(openOperations).toBe(1);
    expect(readFileSync(uploadedPath(hoorseHome, "chunks.txt"), "utf8")).toBe(content);
  });

  it("closes the write handle when an upload overflows", async () => {
    const hoorseHome = makeHoorseHome();
    const uploads = new FileUploadStore({ hoorseHome });
    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "overflow.txt",
      mimeType: "text/plain",
      size: 3,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-overflow-open",
    });
    await uploads.receiveFrame(uploadBegins("req-overflow-open"));
    await expect(
      uploads.receiveFrame(uploadChunk("req-overflow-open", "too long")),
    ).resolves.toEqual(
      expect.objectContaining({
        payload: expect.objectContaining({ error: expect.stringContaining("exceeded") }),
      }),
    );
    expect(existsSync(join(hoorseHome, "uploads"))).toBe(true);
    expect(readdirSync(join(hoorseHome, "uploads"))).toEqual([]);
  });

  it("keeps an active upload alive beyond the initial stale timeout", async () => {
    vi.useFakeTimers();

    const hoorseHome = makeHoorseHome();
    const uploads = new FileUploadStore({ hoorseHome, staleUploadTimeoutMs: 50 });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-slow-active",
    });

    await vi.advanceTimersByTimeAsync(25);
    await expect(uploads.receiveFrame(uploadBegins("req-slow-active"))).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(30);
    await expect(uploads.receiveFrame(uploadChunk("req-slow-active", "hello"))).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(30);
    await expect(
      uploads.receiveFrame(uploadChunk("req-slow-active", " world")),
    ).resolves.toBeNull();

    const path = uploadedPath(hoorseHome, "notes.txt");
    await expect(uploads.receiveFrame(uploadEnds("req-slow-active"))).resolves.toEqual({
      type: "file.upload.response",
      payload: {
        requestId: "req-slow-active",
        file: {
          type: "uploaded_file",
          id: expect.any(String),
          fileName: "notes.txt",
          mimeType: "text/plain",
          size: 11,
          path,
        },
        error: null,
      },
    });
    expect(readFileSync(path, "utf8")).toBe("hello world");
  });
});

let uploadCount = 0;

async function uploadNamed(uploads: FileUploadStore, fileName: string) {
  const requestId = `req-named-${uploadCount++}`;
  uploads.beginUpload({
    type: "file.upload.request",
    fileName,
    mimeType: "text/plain",
    size: 11,
    modifiedAt: "2026-05-02T00:00:00.000Z",
    requestId,
  });
  await uploads.receiveFrame(uploadBegins(requestId));
  await uploads.receiveFrame(uploadChunk(requestId, "hello world"));
  const response = await uploads.receiveFrame(uploadEnds(requestId));
  expect(response?.payload.error).toBeNull();
  return response?.payload.file;
}

function makeHoorseHome(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "file-upload-test-")));
  tempDirs.push(root);
  return root;
}

function uploadBegins(requestId: string): FileTransferFrame {
  return decodeUploadFrame(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileBegin,
      requestId,
      metadata: {
        mime: "text/plain",
        size: 11,
        encoding: "binary",
        modifiedAt: "2026-05-02T00:00:00.000Z",
        fileName: "notes.txt",
      },
    }),
  );
}

function uploadChunk(requestId: string, text: string): FileTransferFrame {
  return decodeUploadFrame(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileChunk,
      requestId,
      payload: new TextEncoder().encode(text),
    }),
  );
}

function uploadEnds(requestId: string): FileTransferFrame {
  return decodeUploadFrame(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileEnd,
      requestId,
    }),
  );
}

function decodeUploadFrame(bytes: Uint8Array): FileTransferFrame {
  const frame = decodeFileTransferFrame(bytes);
  if (!frame) {
    throw new Error("Expected file transfer frame");
  }
  return frame;
}

function uploadedPath(hoorseHome: string, fileName: string): string {
  const root = join(hoorseHome, "uploads");
  const file = readdirSync(root)
    .map((id) => join(root, id, fileName))
    .find((candidate) => existsSync(candidate));
  if (!file) throw new Error(`Upload file ${fileName} is missing`);
  return file;
}
