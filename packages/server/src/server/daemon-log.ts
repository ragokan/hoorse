import { appendFileSync, mkdirSync } from "node:fs";
import { mkdir, open, rename, rm, type FileHandle } from "node:fs/promises";
import path from "node:path";

import type { LogFileSettings } from "./log-file-settings.js";
import { PRIVATE_FILE_MODE } from "./private-files.js";

const DEFAULT_DAEMON_LOG_FILENAME = "daemon.log";
const DEFAULT_LOG_ROTATE_SIZE = "10m";
const DEFAULT_LOG_ROTATE_MAX_FILES = 3;

export interface DaemonLogFile {
  path: string;
  rotate: {
    maxSize: string;
    maxFiles: number;
  };
}

export function resolveDaemonLogFile(
  hoorseHome: string,
  persistedConfig: LogFileSettings,
  env: NodeJS.ProcessEnv = process.env,
): DaemonLogFile {
  const configuredFile = persistedConfig.log?.file;
  const configuredPath = configuredFile?.path;
  const envRotateSize = env.HOORSE_LOG_ROTATE_SIZE?.trim();
  const envRotateMaxFiles = parseOptionalPositiveInteger(env.HOORSE_LOG_ROTATE_COUNT);
  return {
    path: path.resolve(hoorseHome, configuredPath ?? DEFAULT_DAEMON_LOG_FILENAME),
    rotate: {
      maxSize: configuredFile?.rotate?.maxSize ?? envRotateSize ?? DEFAULT_LOG_ROTATE_SIZE,
      maxFiles:
        configuredFile?.rotate?.maxFiles ?? envRotateMaxFiles ?? DEFAULT_LOG_ROTATE_MAX_FILES,
    },
  };
}

function parseOptionalPositiveInteger(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** Parses the same <number>[B|K|M|G] sizes the old rotating-file-stream accepted (unit defaults to M). */
export function parseDaemonLogMaxSize(size: string): number {
  const match = size.trim().match(/^(\d+)\s*([bBkKmMgG])?$/);
  if (!match) return 10 * 1024 * 1024;
  const amount = Number(match[1]);
  const unit = (match[2] ?? "M").toUpperCase();
  let factor = 1;
  if (unit === "G") factor = 1024 ** 3;
  else if (unit === "M") factor = 1024 ** 2;
  else if (unit === "K") factor = 1024;
  const bytes = amount * factor;
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 10 * 1024 * 1024;
}

interface PendingChunk {
  text: string;
  bytes: number;
}

// daemon.log is best effort: a full disk or a replaced log path must not take the daemon down.
// A failed stream is dropped and a new one is opened on the next write, so logging resumes once
// the file is writable again.
//
// Writes are buffered until the next microtask and sent with Bun.write(fd, ...), which performs
// the file write asynchronously, so the logging hot path never blocks on disk. Rotation keeps
// whole lines: the chunk that reaches maxSize is written in full, then the active file is renamed
// like rotating-file-stream named it (YYYYMMDD-HHMM[-index]-daemon.log) and tracked in
// daemon.log.txt, keeping at most maxFiles rotations.
export function createDurableLog(logFile: DaemonLogFile, reportFailure: (message: string) => void) {
  const logPath = logFile.path;
  const maxSize = parseDaemonLogMaxSize(logFile.rotate.maxSize);
  const maxFiles = Math.max(1, Math.floor(logFile.rotate.maxFiles));
  let handle: FileHandle | null = null;
  let size = 0;
  let queue: PendingChunk[] = [];
  let scheduled = false;
  let pumping = false;
  let pumpPromise: Promise<void> | null = null;
  let closed = false;
  let failing = false;

  function reportOnce(error: unknown): void {
    if (failing) return;
    failing = true;
    const message = error instanceof Error ? error.message : String(error);
    reportFailure(`Cannot write ${logPath}, will retry on the next log line: ${message}`);
  }

  async function openActive(): Promise<FileHandle> {
    try {
      return await open(logPath, "a");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await mkdir(path.dirname(logPath), { recursive: true });
      return await open(logPath, "a");
    }
  }

  const logDirectory = path.dirname(logPath);
  const baseName = path.basename(logPath);
  const historyPath = path.join(logDirectory, `${baseName}.txt`);

  function rotatedName(time: Date, index: number): string {
    const pad = (value: number) => `${value > 9 ? "" : "0"}${value}`;
    const month = `${time.getFullYear()}${pad(time.getMonth() + 1)}`;
    const day = pad(time.getDate());
    const hour = pad(time.getHours());
    const minute = pad(time.getMinutes());
    const suffix = index > 0 ? `-${index}` : "";
    return `${month}${day}-${hour}${minute}${suffix}-${baseName}`;
  }

  async function readHistory(): Promise<string[]> {
    try {
      return (await Bun.file(historyPath).text()).split("\n").filter((line) => line.length > 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async function trimHistory(rotated: string): Promise<void> {
    const names = [...(await readHistory()), rotated];
    const entries: Array<{ name: string; size: number; time: number }> = [];
    for (const name of names) {
      try {
        const stats = await Bun.file(name).stat();
        if (stats.isFile()) entries.push({ name, size: stats.size, time: stats.mtimeMs });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    entries.sort((a, b) => a.time - b.time);
    while (entries.length > maxFiles) {
      const oldest = entries.shift()!;
      await rm(oldest.name, { force: true });
    }
    await Bun.write(historyPath, `${entries.map((entry) => entry.name).join("\n")}\n`);
  }

  async function rotate(): Promise<void> {
    if (handle) {
      const current = handle;
      handle = null;
      await current.close();
    }
    const time = new Date();
    let rotated: string | undefined;
    for (let index = 1; index < 1000; index += 1) {
      const candidate = path.join(logDirectory, rotatedName(time, index));
      if (!(await Bun.file(candidate).exists())) {
        rotated = candidate;
        break;
      }
    }
    if (rotated === undefined) throw new Error("Too many destination file attempts");
    await rename(logPath, rotated);
    await trimHistory(rotated);
    const next = await openActive();
    handle = next;
    size = (await next.stat()).size;
  }

  async function ensureOpen(): Promise<FileHandle> {
    if (handle) return handle;
    let next = await openActive();
    let currentSize = (await next.stat()).size;
    if (currentSize >= maxSize) {
      // An oversized file left by a previous run rotates before the next record is appended.
      await next.close();
      handle = null;
      await rotate();
      return handle!;
    }
    handle = next;
    size = currentSize;
    return next;
  }

  async function writeText(file: FileHandle, text: string, bytes: number): Promise<void> {
    const written = await Bun.write(Bun.file(file.fd), text);
    if (written >= bytes) return;
    const encoded = Buffer.from(text, "utf8");
    let offset = written;
    while (offset < bytes) {
      const next = await Bun.write(Bun.file(file.fd), encoded.subarray(offset));
      if (next <= 0) throw new Error("short write");
      offset += next;
    }
  }

  async function pump(): Promise<void> {
    while (queue.length > 0) {
      try {
        const file = await ensureOpen();
        const batch: PendingChunk[] = [];
        let batchBytes = 0;
        while (queue.length > 0) {
          const chunk = queue.shift()!;
          batch.push(chunk);
          batchBytes += chunk.bytes;
          if (size + batchBytes >= maxSize) break;
        }
        const text =
          batch.length === 1 ? batch[0]!.text : batch.map((chunk) => chunk.text).join("");
        await writeText(file, text, batchBytes);
        size += batchBytes;
        failing = false;
        if (size >= maxSize) await rotate();
      } catch (error) {
        // Drop the failed batch and queued lines, like the old stream dropped on error.
        queue = [];
        if (handle) {
          const current = handle;
          handle = null;
          await current.close().catch(() => {
            // The failed handle cannot recover; the next write opens a fresh one.
          });
        }
        size = 0;
        reportOnce(error);
        return;
      }
    }
  }

  function startPump(): void {
    if (pumping) return;
    pumping = true;
    pumpPromise = pump().finally(() => {
      pumping = false;
      pumpPromise = null;
      if (queue.length > 0) schedule();
    });
  }

  function schedule(): void {
    if (pumping || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (pumping) return;
      if (queue.length > 0) startPump();
    });
  }

  async function drain(): Promise<void> {
    while (pumping || queue.length > 0) {
      if (pumping) {
        const active = pumpPromise;
        if (active) await active;
      } else {
        startPump();
        const active = pumpPromise;
        if (active) await active;
      }
    }
  }

  return {
    write(chunk: string | Buffer): void {
      if (closed) return;
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (text.length === 0) return;
      queue.push({ text, bytes: Buffer.byteLength(text) });
      schedule();
    },
    flush(): Promise<void> {
      return drain();
    },
    async close(): Promise<void> {
      closed = true;
      await drain();
      if (handle) {
        const current = handle;
        handle = null;
        await current.close().catch(() => {
          // Shutdown is already draining the log; a close failure has no recovery here.
        });
      }
    },
  };
}

/**
 * Appends one record at once, beside the rotating stream: for a failure before the logger exists,
 * and for the few lines that must be on disk before the next step can be observed.
 */
export function appendDaemonLogRecord(
  logPath: string,
  level: number,
  msg: string,
  fields: Record<string, unknown> = {},
): void {
  try {
    mkdirSync(path.dirname(logPath), { recursive: true });
    appendFileSync(
      logPath,
      `${JSON.stringify({ level, time: Date.now(), pid: process.pid, name: "Daemon", msg, ...fields })}\n`,
      { encoding: "utf8", mode: PRIVATE_FILE_MODE },
    );
  } catch {
    // A record that cannot be written must not stop the daemon from starting or exiting.
  }
}
