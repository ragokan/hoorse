import { appendFileSync, mkdirSync } from "node:fs";
import { mkdir, open, rename, type FileHandle } from "node:fs/promises";
import path from "node:path";

import type { LogFileSettings } from "./log-file-settings.js";
import { PRIVATE_FILE_MODE } from "./private-files.js";
import { isNotFound } from "../utils/errno.js";
import { getErrorMessage } from "@hoorse/protocol/error-utils";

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
): DaemonLogFile {
  const configuredFile = persistedConfig.log?.file;
  const configuredPath = configuredFile?.path;
  return {
    path: path.resolve(hoorseHome, configuredPath ?? DEFAULT_DAEMON_LOG_FILENAME),
    rotate: {
      maxSize: configuredFile?.rotate?.maxSize ?? DEFAULT_LOG_ROTATE_SIZE,
      maxFiles: configuredFile?.rotate?.maxFiles ?? DEFAULT_LOG_ROTATE_MAX_FILES,
    },
  };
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

// daemon.log is best effort: a full disk or a replaced log path must not take the daemon down.
// A failed handle is dropped and a new one is opened on the next write, so logging resumes once
// the file is writable again.
//
// Lines queued while an append runs go out together in the next one, so the logging path never
// waits on the disk. A file that reaches maxSize is renamed to daemon.log.1, older ones move up
// one number, and at most maxFiles of them are kept.
export function createDurableLog(logFile: DaemonLogFile, reportFailure: (message: string) => void) {
  const logPath = logFile.path;
  const maxSize = parseDaemonLogMaxSize(logFile.rotate.maxSize);
  const maxFiles = Math.max(1, Math.floor(logFile.rotate.maxFiles));
  let handle: FileHandle | null = null;
  let size = 0;
  let pending = "";
  let tail = Promise.resolve();
  let closed = false;
  let failing = false;

  async function closeHandle(): Promise<void> {
    const current = handle;
    handle = null;
    // A handle that cannot close has no recovery; the next write opens a fresh one.
    await current?.close().catch(() => {});
  }

  async function openActive(): Promise<FileHandle> {
    try {
      return await open(logPath, "a");
    } catch (error) {
      if (!isNotFound(error)) throw error;
      await mkdir(path.dirname(logPath), { recursive: true });
      return await open(logPath, "a");
    }
  }

  async function rotate(): Promise<void> {
    await closeHandle();
    for (let index = maxFiles - 1; index > 0; index -= 1) {
      await rename(`${logPath}.${index}`, `${logPath}.${index + 1}`).catch((error: unknown) => {
        if (!isNotFound(error)) throw error;
      });
    }
    await rename(logPath, `${logPath}.1`);
  }

  async function append(): Promise<void> {
    const text = pending;
    pending = "";
    try {
      if (!handle) {
        handle = await openActive();
        size = (await handle.stat()).size;
        // An oversized file left by a previous run rotates before the next record is appended.
        if (size >= maxSize) {
          await rotate();
          handle = await openActive();
          size = 0;
        }
      }
      await handle.appendFile(text);
      size += Buffer.byteLength(text);
      failing = false;
      if (size >= maxSize) await rotate();
    } catch (error) {
      await closeHandle();
      if (failing) return;
      failing = true;
      reportFailure(
        `Cannot write ${logPath}, will retry on the next log line: ${getErrorMessage(error)}`,
      );
    }
  }

  return {
    write(chunk: string | Buffer): void {
      if (closed) return;
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (text.length === 0) return;
      if (pending.length === 0) tail = tail.then(append);
      pending += text;
    },
    flush(): Promise<void> {
      return tail;
    },
    async close(): Promise<void> {
      closed = true;
      await tail;
      await closeHandle();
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
