// The download service (stores/download-store.ts over the session read): saving into a folder with a free
// name (the Mac's ~/Downloads), refusing a file past NSH's write limit or one that arrived short, and the
// phone's write-then-share. The files go to a map: a headless run has no data folder, and its only other
// write root is the real ~/Downloads.
//   nsh test src/app/downloads.test.ts
import { expect, test } from "nsh/test";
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
  exists: async (path) => written.has(path),
  mkdir: async () => {},
  // The real fs caps one writeFile at 8 MiB; the fake enforces it so a too-large write cannot pass here.
  writeFile: async (path, data) => {
    if (data.byteLength > MAX_DOWNLOAD_BYTES) throw new Error("writeFile over the 8388608-byte limit");
    written.set(path, new TextDecoder().decode(data));
  },
};
const fs = { readFile: async (path: string, _encoding: "utf8") => written.get(path), exists: async (path: string) => written.has(path) };
const bytes = (text: string) => new TextEncoder().encode(text);
const reader = (data: Uint8Array, size = data.byteLength) => async (maxBytes: number) => {
  expect(maxBytes).toBe(MAX_DOWNLOAD_BYTES + 1);
  return { bytes: data, size };
};

test("saves into the folder; a taken name gets (1), as a download manager does", async () => {
  const restore = configureDownloads({ directory: DIR, fs: memory, mode: "save" });
  const first = await downloadFile({ fileName: "logo.png", read: reader(bytes("one")) });
  expect(first).toEqual({ kind: "saved", path: `${DIR}/logo.png` });
  const second = await downloadFile({ fileName: "logo.png", read: reader(bytes("two")) });
  expect(second).toEqual({ kind: "saved", path: `${DIR}/logo (1).png` });
  expect(await fs.readFile(`${DIR}/logo.png`, "utf8")).toBe("one");
  expect(await fs.readFile(`${DIR}/logo (1).png`, "utf8")).toBe("two");
  restore();
});

test("refuses a file past the 8 MB cap and one that arrived short (encoding none)", async () => {
  const restore = configureDownloads({ directory: DIR, fs: memory, mode: "save" });
  expect(await downloadFile({ fileName: "big.bin", read: reader(bytes("x"), MAX_DOWNLOAD_BYTES + 1) })).toBe(null);
  expect(await fs.exists(`${DIR}/big.bin`)).toBe(false);
  expect(await downloadFile({ fileName: "short.bin", read: reader(new Uint8Array(0), 12) })).toBe(null);
  expect(await fs.exists(`${DIR}/short.bin`)).toBe(false);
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

test("a file past the cap is refused before anything is written", async () => {
  const restore = configureDownloads({ directory: DIR, fs: memory, mode: "save" });
  const big = new Uint8Array(9 * 1024 * 1024).fill(120);
  const result = await downloadFile({ fileName: "big.bin", read: reader(big) });
  expect(result).toBeNull();
  expect(await fs.exists(`${DIR}/big.bin`)).toBe(false);
  expect(MAX_DOWNLOAD_BYTES).toBe(8 * 1024 * 1024);
  restore();
});

test("read progress feeds the progress toast, throttled, and the last chunk always shows", async () => {
  const restore = configureDownloads({ directory: DIR, fs: memory, mode: "save" });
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
