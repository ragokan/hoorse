import "@hoorse/protocol/arktype.config";
import { existsSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import { type } from "arktype";
import {
  addProblem,
  clearProblems,
  createProblemLog,
  createProblemOccurrence,
  deleteProblems,
  expireProblems,
  listProblems,
  ProblemLogFileSchema,
  toProblemLogFile,
  type ProblemInput,
  type ProblemLog,
} from "@hoorse/protocol/problem-log";
import type { ProblemLogTarget, ProblemLogView } from "@hoorse/protocol/messages";
import { writePrivateFileAtomic, writePrivateFileAtomicSync } from "../private-files.js";
import { problemFromPinoLine } from "./pino-line.js";

export const PROBLEM_LOG_FILE_NAME = "problem-log.json";

// One list response carries the whole log. A problem with its stack and five contexts is a few KB,
// so 8 MB holds a few thousand distinct problems.
export const DAEMON_PROBLEM_LOG_MAX_BYTES = 8 * 1024 * 1024;

const FLUSH_DELAY_MS = 2_000;
// Lines waiting for the next flush. A burst past this is counted, not queued.
const MAX_QUEUED_LINES = 2_000;
const FATAL_LEVEL = 60;

const ProblemStoreFileSchema = type({
  version: "1",
  daemon: ProblemLogFileSchema,
});

type ProblemStoreFile = typeof ProblemStoreFileSchema.infer;

export interface DaemonProblemStoreOptions {
  hoorseHome: string;
  /** Where write failures go. Never the daemon logger: a failing write must not log itself. */
  reportWriteFailure?: (error: unknown) => void;
  /** Exists so tests can age entries without waiting a week. */
  now?: () => Date;
}

/**
 * The daemon's problem log under `$HOORSE_HOME`: its own warnings and errors. An entry goes when
 * it stops recurring (a warning after a week, an error after a month, `expireProblems`), or when
 * someone deletes or clears it.
 *
 * Recording only queues the raw line. Parsing, redaction and grouping run on the flush timer, so
 * logging a warning costs the caller a push.
 */
export class DaemonProblemStore {
  readonly path: string;
  private readonly reportWriteFailure: (error: unknown) => void;
  private readonly now: () => Date;
  private readonly daemon: ProblemLog;
  private queue: string[] = [];
  private overflow = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> | null = null;
  private dirty = false;
  // Numbers each snapshot taken for a write. A synchronous write (shutdown) that follows an
  // asynchronous one still on its way is newer, and the older one must not be the last to land.
  private snapshots = 0;
  private lastSyncSnapshot = 0;
  private closed = false;
  private persist = true;

  constructor(options: DaemonProblemStoreOptions) {
    this.path = path.join(options.hoorseHome, PROBLEM_LOG_FILE_NAME);
    this.reportWriteFailure =
      options.reportWriteFailure ??
      ((error) => process.stderr.write(`Problem log write failed: ${String(error)}\n`));
    this.now = options.now ?? (() => new Date());
    const loaded = this.load();
    this.daemon = createProblemLog({
      file: loaded.file?.daemon ?? null,
      maxBytes: DAEMON_PROBLEM_LOG_MAX_BYTES,
    });
    this.expire();
    if (loaded.movedTo) {
      this.record({
        level: "warn",
        source: "daemon",
        message: "The problem log could not be read, so it was moved aside and a new one started",
        fields: { movedTo: loaded.movedTo },
        ...(loaded.error === undefined ? {} : { error: loaded.error }),
      });
    }
  }

  /** Takes a serialized pino line at warn level or above. */
  recordLine(line: string): void {
    if (this.queue.length >= MAX_QUEUED_LINES) {
      this.overflow += 1;
    } else {
      this.queue.push(line);
    }
    if (line.includes(`"level":${FATAL_LEVEL}`)) {
      // The process is about to exit; the timer would never fire.
      this.flushSync();
      return;
    }
    this.scheduleFlush();
  }

  record(input: ProblemInput): void {
    addProblem(this.daemon, createProblemOccurrence(input), {
      maxBytes: DAEMON_PROBLEM_LOG_MAX_BYTES,
    });
    this.markDirty();
  }

  list(): { daemon: ProblemLogView } {
    this.drain();
    this.expire();
    return {
      daemon: {
        entries: listProblems(this.daemon),
        refused: this.daemon.refused,
        bytes: this.daemon.bytes,
        maxBytes: this.daemon.maxBytes,
      },
    };
  }

  /** Deletes from the daemon's log. A client log target, from an older app, deletes nothing. */
  delete(target: ProblemLogTarget, ids: readonly string[]): string[] {
    this.drain();
    if (target.kind !== "daemon") return [];
    const deleted = deleteProblems(this.daemon, ids);
    if (deleted.length > 0) this.markDirty();
    return deleted;
  }

  /** Clears the daemon's log. A client log target, from an older app, clears nothing. */
  clear(target?: ProblemLogTarget): void {
    this.drain();
    if (target && target.kind !== "daemon") return;
    clearProblems(this.daemon);
    this.markDirty();
  }

  /**
   * Writes what is pending. Resolves true once the file holds everything recorded before the
   * call, so a caller can rely on it. False when the write failed, and always when the file can't
   * be used at all.
   */
  async flush(): Promise<boolean> {
    this.drain();
    this.expire();
    // Another caller's write may be on its way, and may not hold what was recorded since.
    while (this.writing) await this.writing;
    if (!this.persist) return false;
    if (!this.dirty) return true;
    this.dirty = false;
    const snapshot = ++this.snapshots;
    let written = true;
    this.writing = writePrivateFileAtomic(this.path, JSON.stringify(this.toFile()))
      .catch((error: unknown) => {
        // Kept dirty: the next problem schedules another try.
        this.dirty = true;
        written = false;
        this.reportWriteFailure(error);
      })
      .finally(() => {
        this.writing = null;
        this.restoreNewerSnapshot(snapshot);
      });
    await this.writing;
    return written;
  }

  flushSync(): void {
    this.drain();
    if (!this.dirty || !this.persist) return;
    try {
      const snapshot = ++this.snapshots;
      writePrivateFileAtomicSync(this.path, JSON.stringify(this.toFile()));
      this.lastSyncSnapshot = snapshot;
      this.dirty = false;
    } catch (error) {
      this.reportWriteFailure(error);
    }
  }

  // A write that began before a synchronous one and ended after it replaced the file with an
  // older snapshot, so the newest state is written again.
  private restoreNewerSnapshot(finished: number): void {
    if (this.lastSyncSnapshot <= finished) return;
    try {
      writePrivateFileAtomicSync(this.path, JSON.stringify(this.toFile()));
    } catch (error) {
      this.dirty = true;
      this.reportWriteFailure(error);
    }
  }

  /** Writes what is pending and stops the timer. Lines that arrive later still reach the file. */
  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.closed = true;
    this.flushSync();
  }

  private drain(): void {
    const lines = this.queue;
    this.queue = [];
    for (const line of lines) {
      const input = problemFromPinoLine(line);
      if (input)
        addProblem(this.daemon, createProblemOccurrence(input), {
          maxBytes: DAEMON_PROBLEM_LOG_MAX_BYTES,
        });
    }
    if (this.overflow > 0) {
      addProblem(
        this.daemon,
        createProblemOccurrence({
          level: "warn",
          source: "daemon",
          message: "Warnings and errors arrived faster than the problem log could keep them",
          fields: { skipped: this.overflow },
        }),
        { maxBytes: DAEMON_PROBLEM_LOG_MAX_BYTES },
      );
      this.overflow = 0;
    }
    if (lines.length > 0) this.dirty = true;
  }

  /** Drops what stopped recurring. */
  private expire(): void {
    if (expireProblems(this.daemon, this.now()).length > 0) this.markDirty();
  }

  private markDirty(): void {
    this.dirty = true;
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.closed) {
      this.flushSync();
      return;
    }
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, FLUSH_DELAY_MS);
    this.timer.unref?.();
  }

  private toFile(): ProblemStoreFile {
    return { version: 1, daemon: toProblemLogFile(this.daemon) };
  }

  // An unreadable file is moved aside, never deleted: it may hold the only record of a problem.
  // When even that fails, the store keeps this run's problems in memory and leaves the file be.
  private load(): {
    file: ProblemStoreFile | null;
    movedTo?: string;
    error?: unknown;
  } {
    if (!existsSync(this.path)) return { file: null };
    try {
      const text = readFileSync(this.path, "utf8");
      if (Buffer.byteLength(text) > DAEMON_PROBLEM_LOG_MAX_BYTES)
        throw new Error("Problem log exceeds its byte budget");
      const raw: unknown = JSON.parse(text);
      const file = ProblemStoreFileSchema.assert(raw);
      const daemon = createProblemLog({
        file: file.daemon,
        maxBytes: DAEMON_PROBLEM_LOG_MAX_BYTES,
      });
      if (daemon.bytes > DAEMON_PROBLEM_LOG_MAX_BYTES)
        throw new Error("Daemon problem log exceeds its byte budget");
      return { file };
    } catch (error) {
      const movedTo = `${this.path}.unreadable-${Date.now()}`;
      try {
        renameSync(this.path, movedTo);
      } catch (renameError) {
        this.persist = false;
        this.reportWriteFailure(renameError);
        return { file: null };
      }
      return { file: null, movedTo, error };
    }
  }
}
