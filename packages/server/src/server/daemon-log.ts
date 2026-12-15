import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { Writable } from "node:stream";
import { createStream as createRotatingFileStream } from "rotating-file-stream";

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

function toRotatingFileStreamSize(size: string): string {
  const trimmed = size.trim();
  const match = trimmed.match(/^(\d+)\s*([bBkKmMgG])?$/);
  if (!match) return trimmed;
  return `${match[1]}${(match[2] ?? "M").toUpperCase()}`;
}

// daemon.log is best effort: a full disk or a replaced log path must not take the daemon down.
// A failed stream is dropped and a new one is opened on the next write, so logging resumes once
// the file is writable again.
export function createDurableLog(logFile: DaemonLogFile, reportFailure: (message: string) => void) {
  let stream: Writable | null = null;
  let failing = false;
  // A write to an ended stream destroys it and fails the lines still queued behind it, so once
  // close() runs the log takes no more writes.
  let closed = false;

  const open = (): Writable => {
    const next: Writable = createRotatingFileStream(path.basename(logFile.path), {
      path: path.dirname(logFile.path),
      size: toRotatingFileStreamSize(logFile.rotate.maxSize),
      maxFiles: logFile.rotate.maxFiles,
    });
    next.on("error", (error) => {
      if (stream === next) stream = null;
      if (!failing) {
        failing = true;
        reportFailure(
          `Cannot write ${logFile.path}, will retry on the next log line: ${error.message}`,
        );
      }
    });
    return next;
  };

  return {
    write(chunk: string | Buffer): void {
      if (closed) return;
      stream ??= open();
      stream.write(chunk, (error) => {
        if (!error) failing = false;
      });
    },
    close(): Promise<void> {
      closed = true;
      return new Promise((resolve) => {
        if (!stream) {
          resolve();
          return;
        }
        stream.end(() => resolve());
      });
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
