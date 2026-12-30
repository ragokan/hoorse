// Downloading a host's file to this device: the bytes over the connection already open, the size checked against what
// arrived.
// - The Mac: the system's save dialog asks where first, starting in ~/Downloads (it also asks before it replaces a
//   file, and what it answers may be written whatever nsh.json's `fs.write` says), then a toast with where it went.
// - iOS and Android: written under the app's data folder, then the system's share sheet (nsh-extra `Share`),
//   where the user saves it to Files or sends it on.
// - The web: not offered (`canDownloadFiles()`).
// The cap is NSH `writeFile`'s 64 MiB single-write limit (no append exists): a larger file is refused
// before it is written, with the limit named. A progress toast (percent, speed, ETA, bar) tracks the
// read. Lifting the cap needs a native append.
import fs from "fs/promises";
import os from "os";
import { platform, View, type JSX, type ViewRef } from "nsh";
import { Progress } from "nsh/base";
import { FileDialog, type SaveFileOptions } from "nsh/desktop";
import { formatFileSize } from "../core/ext/format";
import { toast, UiText } from "../ui";

/** The largest download: NSH `writeFile`'s single-write limit (no append). */
export const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;

export interface DownloadRequest {
  /** The name to save under (the path's last segment). */
  fileName: string;
  /** Reads the file from its host, at most `maxBytes`, reporting chunk progress (Core's `host.files.read`). */
  read: (
    maxBytes: number,
    onProgress?: (receivedBytes: number, totalBytes: number) => void,
  ) => Promise<{ bytes: Uint8Array; size: number }>;
  /** The control that asked, for the share sheet's popover (iPad). */
  anchor?: ViewRef;
}

export type DownloadResult = { kind: "saved"; path: string } | { kind: "canceled" } | { kind: "shared"; path: string; action: "shared" | "dismissed" };

interface ShareApi {
  available(): Promise<boolean>;
  show(content: { title?: string; files?: string[]; anchor?: ViewRef }): Promise<{ action: "shared" | "dismissed" }>;
}

/** The file calls the service makes (`fs/promises`'s). */
export interface DownloadFileSystem {
  mkdir(path: string, options: { recursive: true }): Promise<void>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
}

interface DownloadOptions {
  /** Where a phone writes the file, or the Mac's dialog starts, instead of the platform's folder. */
  directory?: string;
  /** Asks where to save, null when canceled, instead of the system's dialog (`nsh test` can't answer that one). */
  saveFile?: (options: SaveFileOptions) => Promise<string | null>;
  /** The files written to (tests: a map, so a headless run never touches the disk; its data folder is null). */
  fs?: DownloadFileSystem;
  /** The share sheet to use (`null`: none), instead of nsh-extra's. */
  share?: ShareApi | null;
  /** Save as the Mac does (ask where) or as a phone does (then share). Default: the platform's. */
  mode?: "save" | "share";
}

let options: DownloadOptions = {};

/** Tests: where downloads go and which share sheet takes them. Returns a restorer. */
export function configureDownloads(next: DownloadOptions): () => void {
  const previous = options;
  options = next;
  return () => {
    options = previous;
  };
}

const isPhone = () => platform.os === "ios" || platform.os === "android";

/** Whether this device can download a host's file (not on the web, which has no file to write). */
export function canDownloadFiles(): boolean {
  return platform.os !== "web";
}

async function loadShare(): Promise<ShareApi | null> {
  if (options.share !== undefined) return options.share;
  try {
    // @ts-ignore: nsh-extra's declarations exist where nsh.json links it (iOS and Android).
    const mod = (await import("nsh-extra")) as { Share?: ShareApi };
    return mod.Share && (await mod.Share.available()) ? mod.Share : null;
  } catch {
    return null;
  }
}

/** A file name the folder can take: the path's separators and a leading dot dropped (resolveDownloadTargetFile). */
export function safeDownloadName(fileName: string): string {
  const name = fileName.split(/[\\/]/).pop()?.trim().replace(/^\.+/, "") ?? "";
  return name || "download";
}

/** The phone's folder for files on their way to the share sheet. */
function shareFolder(): string {
  if (options.directory) return options.directory;
  const data = process.dataDir;
  if (!data) throw new Error("This device has no folder to save the file in.");
  return `${data}/downloads`;
}

/** Asks where to save on the Mac; null when canceled. */
function chooseTarget(fileName: string): Promise<string | null> {
  const home = os.homedir();
  const directory = options.directory ?? (home ? `${home}/Downloads` : undefined);
  return (options.saveFile ?? FileDialog.saveFile)({ fileName, directory });
}

const failureText = (error: unknown) => (error instanceof Error && error.message ? error.message : "Download failed");

/** `~/Downloads/name` for the toast (the home folder written as `~`). */
function displayPath(path: string): string {
  try {
    const home = os.homedir();
    if (home && path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  } catch {
    // No home folder here: the full path.
  }
  return path;
}

/** Formats a transfer rate in bytes per second as a human-readable string. */
export function formatDownloadSpeed(bytesPerSecond: number): string {
  if (bytesPerSecond < 1024) return `${Math.round(bytesPerSecond)} B/s`;
  return `${formatFileSize(bytesPerSecond)}/s`;
}

/** Formats a remaining duration in seconds as a human-readable ETA. */
export function formatDownloadEta(seconds: number): string {
  if (seconds < 1) return "< 1s";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

interface DownloadProgress {
  percent: number;
  speed: number;
  eta: number;
}

/** The progress toast's body: the name, percent/speed/ETA, the bar. */
function downloadToastMessage(fileName: string, progress: DownloadProgress | null): JSX.Element {
  return (
    <View class="min-w-[220px] gap-1">
      <UiText size="base" weight="semibold" numberOfLines={1}>
        {fileName}
      </UiText>
      <UiText size="sm" color="foreground-muted">
        {progress
          ? `${Math.round(progress.percent * 100)}% \u00b7 ${formatDownloadSpeed(progress.speed)} \u00b7 ${formatDownloadEta(progress.eta)}`
          : "Starting..."}
      </UiText>
      {progress ? (
        <Progress
          class="mt-1"
          value={Math.round(progress.percent * 100)}
          accessibilityLabel="Download progress"
          trackClass="h-[3px] overflow-hidden rounded-(--radius-round) bg-surface2"
          indicatorClass="h-full rounded-(--radius-round) bg-foreground"
        />
      ) : null}
    </View>
  );
}
/**
 * Reads the file and saves it (see above); on the Mac nothing is read until a place is chosen. Resolves what
 * happened, or null after a failure, which it shows as an error toast ("Download failed" / the error's message).
 */
export async function downloadFile(request: DownloadRequest): Promise<DownloadResult | null> {
  const fileName = safeDownloadName(request.fileName);
  const mode = options.mode ?? (isPhone() ? "share" : "save");
  if (!canDownloadFiles()) {
    toast.error("Downloads are not available here.");
    return null;
  }
  let target: string | null = null;
  if (mode === "save") {
    try {
      target = await chooseTarget(fileName);
    } catch (error) {
      toast.error(failureText(error));
      return null;
    }
    if (!target) return { kind: "canceled" };
  }
  // The progress toast: shown from the first byte, replaced as the read reports
  // chunks (throttled), and replaced again by the completion or error toast.
  let showProgress = toast.show(downloadToastMessage(fileName, null), { durationMs: null, testID: "download-toast" });
  const startedAt = Date.now();
  let lastProgressShown = 0;
  const onProgress = (received: number, total: number) => {
    if (!total) return;
    const now = Date.now();
    if (received < total && now - lastProgressShown < 250) return;
    lastProgressShown = now;
    const elapsed = (now - startedAt) / 1000;
    const speed = elapsed > 0 ? received / elapsed : 0;
    const eta = speed > 0 ? (total - received) / speed : 0;
    showProgress = toast.show(
      downloadToastMessage(fileName, { percent: received / total, speed, eta }),
      { durationMs: null, testID: "download-toast" },
    );
  };
  try {
    // One byte past the limit tells a file that is too large from one that just fits; the read itself
    // stops at the cap, so a refused file is never fully downloaded or written.
    const { bytes, size } = await request.read(MAX_DOWNLOAD_BYTES + 1, onProgress);
    if (size > MAX_DOWNLOAD_BYTES) throw new Error(`${fileName} is too large (max 64 MB)`);
    // A daemon without a binary channel answers no content and the real size: never save that.
    if (bytes.byteLength !== size) throw new Error(`File transfer incomplete: expected ${size} bytes, received ${bytes.byteLength}.`);
    const files = options.fs ?? fs;
    if (target) {
      await files.writeFile(target, bytes);
      toast.show(`Downloaded to ${displayPath(target)}`, { variant: "success", testID: "download-toast" });
      return { kind: "saved", path: target };
    }
    const directory = shareFolder();
    await files.mkdir(directory, { recursive: true });
    const path = `${directory}/${fileName}`;
    await files.writeFile(path, bytes);
    showProgress();
    const share = await loadShare();
    if (!share) throw new Error("Sharing is not available on this device.");
    const { action } = await share.show({ title: fileName, files: [path], anchor: request.anchor });
    return { kind: "shared", path, action };
  } catch (error) {
    toast.error(failureText(error));
    return null;
  }
}