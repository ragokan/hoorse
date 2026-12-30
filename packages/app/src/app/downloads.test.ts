// The download service (over the session read): saving where the Mac's dialog says, refusing a file past NSH's write limit or one that arrived short, and the
// phone's write-then-share. The files go to a map: a headless run has no data folder, and its only other
// write root is the real ~/Downloads.
//   nsh test src/app/downloads.test.ts
import { expect, test } from "nsh/test";
import type { SaveFileOptions } from "nsh/desktop";
import { toast } from "../ui";
import {
  configureDownloads,
  downloadFile,
  type DownloadFileSystem,
  formatDownloadEta,
  formatDownloadSpeed,
  MAX_DOWNLOAD_BYTES,
  safeDownloadName,
} from "./downloads";

const DIR = "/Users/test/Downloads";
const written = new Map<string, string>();
const memory: DownloadFileSystem = {
  mkdir: async () => {},
  // The real fs caps one writeFile at 64 MiB; the fake enforces it so a too-large write cannot pass here.
  writeFile: async (path, data) => {
    if (data.byteLength > MAX_DOWNLOAD_BYTES) throw new Error("writeFile over the 67108864-byte limit");
    written.set(path, new TextDecoder().decode(data));
  },
};
const fs = { readFile: async (path: string, _encoding: "utf8") => written.get(path), exists: async (path: string) => written.has(path) };
/** The dialog's Save button, pressed with nothing changed. */
const suggested = async (options: SaveFileOptions) => `${options.directory}/${options.fileName}`;
const bytes = (text: string) => new TextEncoder().encode(text);
const reader = (data: Uint8Array, size = data.byteLength) => async (maxBytes: number) => {
  expect(maxBytes).toBe(MAX_DOWNLOAD_BYTES + 1);
  return { bytes: data, size };
};

test("the Mac asks where to save, starting in the folder with the file's name, and writes there", async () => {
  const asked: SaveFileOptions[] = [];
  const saveFile = async (options: SaveFileOptions) => (asked.push(options), "/Users/test/Desktop/mark.png");
  const restore = configureDownloads({ directory: DIR, saveFile, fs: memory, mode: "save" });
  expect(await downloadFile({ fileName: "logo.png", read: reader(bytes("one")) })).toEqual({ kind: "saved", path: "/Users/test/Desktop/mark.png" });
  expect(asked).toEqual([{ fileName: "logo.png", directory: DIR }]);
  expect(await fs.readFile("/Users/test/Desktop/mark.png", "utf8")).toBe("one");
  restore();
});

test("canceling the dialog reads and writes nothing", async () => {
  const restore = configureDownloads({ directory: DIR, saveFile: async () => null, fs: memory, mode: "save" });
  let reads = 0;
  const read = async () => ((reads += 1), { bytes: bytes("x"), size: 1 });
  expect(await downloadFile({ fileName: "never.txt", read })).toEqual({ kind: "canceled" });
  expect(reads).toBe(0);
  expect(await fs.exists(`${DIR}/never.txt`)).toBe(false);
  restore();
});

test("refuses a file past the 64 MB cap and one that arrived short (encoding none)", async () => {
  const restore = configureDownloads({ directory: DIR, saveFile: suggested, fs: memory, mode: "save" });
  expect(await downloadFile({ fileName: "big.bin", read: reader(bytes("x"), MAX_DOWNLOAD_BYTES + 1) })).toBe(null);
  expect(await fs.exists(`${DIR}/big.bin`)).toBe(false);
  expect(await downloadFile({ fileName: "short.bin", read: reader(new Uint8Array(0), 12) })).toBe(null);
  expect(await fs.exists(`${DIR}/short.bin`)).toBe(false);
  restore();
});

test("a file of 9 MiB saves: one write takes up to 64 MiB", async () => {
  const restore = configureDownloads({ directory: DIR, saveFile: suggested, fs: memory, mode: "save" });
  const big = new Uint8Array(9 * 1024 * 1024);
  expect(await downloadFile({ fileName: "nine.bin", read: reader(big) })).toEqual({ kind: "saved", path: `${DIR}/nine.bin` });
  restore();
});

test("on a phone the file is written, then handed to the share sheet", async () => {
  const shown: { title?: string; files?: string[] }[] = [];
  const restore = configureDownloads({
    directory: DIR,
    fs: memory,
    mode: "share",
    share: { available: async () => true, show: async (content) => (shown.push(content), { action: "shared" }) },
  });
  const result = await downloadFile({ fileName: "notes.txt", read: reader(bytes("hello")) });
  expect(result).toEqual({ kind: "shared", path: `${DIR}/notes.txt`, action: "shared" });
  expect(shown).toEqual([{ title: "notes.txt", files: [`${DIR}/notes.txt`], anchor: undefined }]);
  // Without a share sheet it fails rather than leaving the file unreachable.
  configureDownloads({ directory: DIR, fs: memory, mode: "share", share: null });
  expect(await downloadFile({ fileName: "notes.txt", read: reader(bytes("hello")) })).toBe(null);
  restore();
});

test("the name is the path's last segment, without a leading dot", () => {
  expect(safeDownloadName("src/a/b.txt")).toBe("b.txt");
  expect(safeDownloadName(".env")).toBe("env");
  expect(safeDownloadName("  ")).toBe("download");
});

test("read progress feeds the progress toast, throttled, and the last chunk always shows", async () => {
  const restore = configureDownloads({ directory: DIR, saveFile: suggested, fs: memory, mode: "save" });
  // The toasts the download shows, as they are shown: what its read reports is the only thing that can add one.
  const shown: { message: unknown; testID?: string }[] = [];
  const show = toast.show;
  toast.show = (message, options) => {
    shown.push({ message, testID: options?.testID });
    return show(message, options);
  };
  try {
    const result = await downloadFile({
      fileName: "prog.bin",
      read: async (maxBytes, onProgress) => {
        expect(maxBytes).toBe(MAX_DOWNLOAD_BYTES + 1);
        onProgress?.(100, 1024);
        // Inside the throttle (250 ms) of the report above: not shown.
        onProgress?.(200, 1024);
        // The last chunk shows whatever the throttle says.
        onProgress?.(1024, 1024);
        return { bytes: bytes("x".repeat(1024)), size: 1024 };
      },
    });
    expect(result).toEqual({ kind: "saved", path: `${DIR}/prog.bin` });
    // The progress toast is an element (the name, the percentage, the bar); the completion is text.
    const progress = shown.filter((entry) => entry.testID === "download-toast" && typeof entry.message !== "string");
    // "Starting…" as the read begins, then the two reports that were not throttled away.
    expect(progress).toHaveLength(3);
    const last = shown.at(-1)?.message;
    expect(typeof last === "string" && last.startsWith("Downloaded to")).toBe(true);
  } finally {
    toast.show = show;
    restore();
  }
});

test("progress formatting matches the source's speed/ETA text", () => {
  expect(formatDownloadSpeed(512)).toBe("512 B/s");
  expect(formatDownloadSpeed(2048)).toBe("2.0 KB/s");
  expect(formatDownloadEta(0.5)).toBe("< 1s");
  expect(formatDownloadEta(30)).toBe("30s");
  expect(formatDownloadEta(65)).toBe("1m 5s");
});
