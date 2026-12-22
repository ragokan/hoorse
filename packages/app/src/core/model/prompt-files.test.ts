// Prompt attachments: inline vs upload, size limits, file: URIs, folder-file selections. The upload
// callback here resolves with the host path (HostStore.uploadFile) instead of the daemon's raw reply.
import { describe, expect, test } from "nsh/test";
import {
  assertPromptSize,
  directoryPromptFile,
  fileUri,
  folderFileLabel,
  mimeTypeForPath,
  preparePromptFile,
  preparePromptFiles,
  selectFolderFileBytes,
  type PromptFileSource,
  type PromptSelectionError,
} from "./prompt-files";

describe("preparePromptFile(s)", () => {
  for (const size of [12, 300_000]) {
    test(`preserves source context in the prompt name for ${size} bytes`, async () => {
      const bytes = new Uint8Array(size).fill(65);
      const [prepared] = await preparePromptFiles(
        [{ fileName: "index.ts", promptName: "src/one/index.ts · 100-110", mimeType: "text/plain", readBytes: async () => bytes }],
        async (input) => {
          expect(input.fileName).toBe("index.ts");
          return { path: "/private/uploads/index.ts" };
        },
      );
      expect(prepared!.name).toBe("index.ts");
      expect(prepared!.part.name).toBe("src/one/index.ts · 100-110");
      expect(prepared!.part.uri).toBe(
        size > 256 * 1024 ? "file:///private/uploads/index.ts" : `data:text/plain;base64,${btoa("A".repeat(size))}`,
      );
    });
  }

  const noUpload = async () => {
    throw new Error("Unexpected upload");
  };
  const image = (fileName: string, mimeType: string, size = 8): PromptFileSource => ({
    fileName,
    mimeType,
    byteSize: size,
    readBytes: async () => new Uint8Array(size),
  });

  // OpenCode sends a model PNG, JPEG, GIF and WebP only: any other image would be dropped without a word.
  for (const [name, mimeType, renamed] of [
    ["photo.HEIC", "image/heic", "photo.png"],
    ["scan.tif", "image/tiff", "scan.png"],
    ["still.avif", "image/avif", "still.png"],
    ["shot.bmp", "image/bmp", "shot.png"],
  ] as const) {
    test(`${name} goes as a PNG, and the budget counts what is sent, not the original`, async () => {
      const [prepared] = await preparePromptFiles([image(name, mimeType, 5 * 1024 * 1024)], noUpload, 0, async () => new Uint8Array([1, 2, 3]));
      expect([prepared!.name, prepared!.mimeType, prepared!.part.name, prepared!.part.uri]).toEqual([renamed, "image/png", renamed, "data:image/png;base64,AQID"]);
    });
  }

  test("a converted image that does not fit what is left is made smaller", async () => {
    const edges: number[] = [];
    const [prepared] = await preparePromptFiles(
      [image("photo.heic", "image/heic")],
      noUpload,
      4 * 1024 * 1024 - 100,
      async (_bytes, _type, edge) => {
        edges.push(edge);
        return new Uint8Array(edge > 1024 ? 200 : 50);
      },
    );
    expect([edges, prepared!.size]).toEqual([[1568, 1024], 50]);
  });

  test("an image this device cannot convert is refused by name, and the files with it are kept", async () => {
    const refused = await preparePromptFiles([image("scan.tiff", "image/tiff"), image("a.txt", "text/plain")], noUpload, 0, async () => {
      throw new Error("cannot read the size");
    }).then(
      () => undefined,
      (error: PromptSelectionError) => error,
    );
    expect([refused!.message, refused!.prepared.map((file) => file.name)]).toEqual([
      "scan.tiff can't be attached: models read PNG, JPEG, GIF and WebP images, and this device could not convert it.",
      ["a.txt"],
    ]);
  });

  test("refuses the combined prompt budget before reading or uploading the selection", async () => {
    await expect(
      preparePromptFiles(
        [
          {
            fileName: "too-much.txt",
            mimeType: "text/plain",
            byteSize: 3 * 1024 * 1024,
            readBytes: async () => {
              throw new Error("Unexpected read");
            },
          },
        ],
        async () => {
          throw new Error("Unexpected upload");
        },
        2 * 1024 * 1024,
      ),
    ).rejects.toThrow("Attachments are limited to 4 MiB per prompt");
  });

  for (const [path, uri] of [
    ["C:\\Users\\Picked Files\\100% notes.txt", "file:///C:/Users/Picked%20Files/100%25%20notes.txt"],
    ["\\\\host\\share\\picked #notes.txt", "file://host/share/picked%20%23notes.txt"],
  ] as const) {
    test(`preserves native host file paths: ${path}`, async () => {
      const bytes = new Uint8Array(300_000);
      const prepared = await preparePromptFile(
        { fileName: "notes.txt", mimeType: "text/plain", byteSize: bytes.length, readBytes: async () => bytes },
        async () => ({ path }),
      );
      expect(prepared.part.uri).toBe(uri);
    });
  }

  test("refuses an oversized selection before reading or uploading its bytes", async () => {
    await expect(
      preparePromptFile(
        {
          fileName: "oversized.txt",
          mimeType: "text/plain",
          byteSize: 4 * 1024 * 1024 + 1,
          readBytes: async () => {
            throw new Error("Unexpected read");
          },
        },
        async () => {
          throw new Error("Unexpected upload");
        },
      ),
    ).rejects.toThrow("Attachments are limited to 4 MiB per prompt");
  });

  test("builds native inline parts for small picked files and host URIs for larger files", async () => {
    const file = await preparePromptFile(
      { fileName: "notes.txt", mimeType: "text/plain", byteSize: 5, readBytes: async () => new TextEncoder().encode("hello") },
      async () => {
        throw new Error("Small files do not need uploading");
      },
    );
    expect(file.part).toEqual({ name: "notes.txt", uri: "data:text/plain;base64,aGVsbG8=" });
    const large = new Uint8Array(300_000).fill(65);
    const uploaded = await preparePromptFile(
      { fileName: "long notes.txt", mimeType: "text/plain", byteSize: large.length, readBytes: async () => large },
      async (input) => {
        expect(input.bytes.byteLength).toBe(large.length);
        return { path: "/private/uploads/long #notes.txt" };
      },
    );
    expect(uploaded.part).toEqual({ name: "long notes.txt", uri: "file:///private/uploads/long%20%23notes.txt" });
  });

  test("uploads a large image but keeps its inline preview", async () => {
    const image = new Uint8Array(300_000).fill(1);
    let uploads = 0;
    const prepared = await preparePromptFile(
      { fileName: "shot.png", mimeType: "image/png", readBytes: async () => image },
      async () => {
        uploads++;
        return { path: "/private/uploads/shot.png" };
      },
    );
    expect(uploads).toBe(1);
    expect(prepared.part.uri).toBe("file:///private/uploads/shot.png");
    expect(prepared.previewUri?.startsWith("data:image/png;base64,")).toBe(true);
  });

  test("keeps native directory references as encoded host URIs without uploading bytes", () => {
    const directory = directoryPromptFile("/repo/project", "folder #1/");
    expect(directory.part).toEqual({ uri: "file:///repo/project/folder%20%231/", name: "folder #1/" });
    expect(directory.mimeType).toBe("application/x-directory");
    expect(directory.size).toBe(0);
    expect(directoryPromptFile("C:\\repo", "nested/").part.uri).toBe("file:///C:/repo/nested/");
  });
});

describe("helpers", () => {
  test("fileUri refuses a relative upload path", () => {
    expect(() => fileUri("uploads/a.txt")).toThrow("The upload did not return an absolute host path.");
  });

  test("folder-file labels and line ranges", () => {
    expect(folderFileLabel("src/a.ts")).toBe("src/a.ts");
    expect(folderFileLabel("src/a.ts", { kind: "line_range", startLine: 3, endLine: 9 })).toBe("src/a.ts · 3-9");
    const bytes = new TextEncoder().encode("one\ntwo\nthree\nfour");
    expect(new TextDecoder().decode(selectFolderFileBytes(bytes, { kind: "line_range", startLine: 2, endLine: 3 }))).toBe("two\nthree");
    expect(selectFolderFileBytes(bytes, { kind: "whole_file" })).toBe(bytes);
  });

  test("MIME types follow the app: raster images, else generic bytes", () => {
    expect(mimeTypeForPath("a/b/shot.PNG")).toBe("image/png");
    expect(mimeTypeForPath("photo.jpeg?x=1")).toBe("image/jpeg");
    expect(mimeTypeForPath("src/index.ts")).toBe("application/octet-stream");
    expect(mimeTypeForPath("Makefile")).toBe("application/octet-stream");
  });

  test("assertPromptSize counts base64 for inline and uploaded files alike", () => {
    const part = (size: number) => ({ name: "a", mimeType: "text/plain", size, part: { uri: "file:///a", name: "a" } });
    expect(() => assertPromptSize("hi", [part(1024)])).not.toThrow();
    expect(() => assertPromptSize("hi", [part(6 * 1024 * 1024)])).toThrow("Prompt text and attachments are too large together.");
  });
});
test("an inlined attachment is base64 through one native Buffer call", async () => {
  const bytes = Uint8Array.from({ length: 200_000 }, (_, index) => (index * 7) & 255);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const from = Buffer.from;
  let calls = 0;
  Buffer.from = ((...args: Parameters<typeof Buffer.from>) => {
    calls++;
    return (from as (...args: unknown[]) => Buffer).apply(Buffer, args);
  }) as typeof Buffer.from;
  try {
    const [prepared] = await preparePromptFiles(
      [{ fileName: "shot.png", mimeType: "image/png", readBytes: async () => bytes }],
      async () => {
        throw new Error("Unexpected upload");
      },
    );
    expect(prepared!.part.uri).toBe(`data:image/png;base64,${btoa(binary)}`);
    expect(calls).toBe(1);
  } finally {
    Buffer.from = from;
  }
});
