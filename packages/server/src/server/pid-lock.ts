import "@hoorse/protocol/arktype.config";
import { open, readFile, stat, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { ensurePrivateDirectory } from "./private-files.js";
import { uptime } from "node:os";
import { join } from "node:path";
import { getHostName } from "./host-name.js";
import { type } from "arktype";

import {
  DAEMON_PID_FILE,
  DaemonLockObservationSchema,
  isSameDaemonIdentity,
  writtenDuringThisBoot,
} from "@hoorse/protocol/local-daemon";

const PidLockInfoSchema = DaemonLockObservationSchema.merge({ hostname: "string", uid: "number" });

export type PidLockInfo = typeof PidLockInfoSchema.infer;

function parsePidLockInfo(raw: unknown): PidLockInfo | null {
  const result = PidLockInfoSchema(raw);
  return result instanceof type.errors ? null : result;
}

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}

export class PidLockError extends Error {
  constructor(
    message: string,
    public readonly existingLock?: PidLockInfo,
  ) {
    super(message);
    this.name = "PidLockError";
  }
}

const PID_LOCK_READ_RETRY_ATTEMPTS = 10;
const PID_LOCK_READ_RETRY_DELAY_MS = 50;

function isPidRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isErrnoException(error) && error.code === "EPERM";
  }
}

/**
 * Whether the process that wrote this lock is still running.
 *
 * A PID alone does not identify the daemon: the operating system hands the number to
 * something else once the daemon is gone, and a reboot reassigns it freely. A process
 * cannot predate the boot it runs under, so a lock written during another boot is abandoned
 * however alive its PID looks.
 */
export function isPidLockOwnerRunning(lock: PidLockInfo): boolean {
  if (!writtenDuringThisBoot(lock, uptime())) return false;
  return isPidRunning(lock.pid);
}

function getPidFilePath(hoorseHome: string): string {
  return join(hoorseHome, DAEMON_PID_FILE);
}

async function readPidLock(pidPath: string): Promise<PidLockInfo | null> {
  let lastError: unknown;
  let empty = false;
  for (let attempt = 0; attempt < PID_LOCK_READ_RETRY_ATTEMPTS; attempt++) {
    try {
      const content = await readFile(pidPath, "utf-8");
      empty = content === "";
      if (!empty) {
        const lock = parsePidLockInfo(JSON.parse(content));
        if (lock) return lock;
        lastError = new Error("Invalid lock shape");
      }
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT") return null;
      empty = false;
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, PID_LOCK_READ_RETRY_DELAY_MS));
  }
  // A daemon writes its lock right after creating the file, so a file still empty
  // after the retries was abandoned in between and names no owner.
  if (empty) return null;
  throw Object.assign(
    new PidLockError(`Cannot read daemon state at ${pidPath}: ${String(lastError)}`),
    { code: "DAEMON_STATE_READ_FAILED" },
  );
}

function resolveOwnerPid(ownerPid?: number): number {
  if (typeof ownerPid === "number" && Number.isInteger(ownerPid) && ownerPid > 0) {
    return ownerPid;
  }
  return process.pid;
}

interface AcquirePidLockOptions {
  ownerPid?: number;
  /**
   * The daemon this one succeeds after a restart. Its lock is taken over once it has exited and
   * keeps its startedAt, so the lock goes on naming the launch: the desktop app recognises the
   * daemon it started by that.
   */
  replaces?: number;
}

// The daemon a successor replaces exits right after starting it.
const HANDOFF_TIMEOUT_MS = 15_000;

async function waitForExit(pid: number): Promise<void> {
  const deadline = Date.now() + HANDOFF_TIMEOUT_MS;
  while (isPidRunning(pid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export function isSamePidLock(
  left: Pick<PidLockInfo, "pid" | "startedAt">,
  right: Pick<PidLockInfo, "pid" | "startedAt">,
): boolean {
  return isSameDaemonIdentity(left, right);
}

function createLockHeldError(lock: PidLockInfo): PidLockError {
  return new PidLockError(
    `Another Hoorse daemon is already running (PID ${lock.pid}, started ${lock.startedAt})`,
    lock,
  );
}

async function clearExistingPidLock(
  pidPath: string,
  existingLock: PidLockInfo,
  lockOwnerPid: number,
): Promise<"already_owned" | "cleared"> {
  const lockOwnerRunning = isPidLockOwnerRunning(existingLock);
  if (existingLock.pid === lockOwnerPid && lockOwnerRunning) {
    return "already_owned";
  }

  if (lockOwnerRunning) throw createLockHeldError(existingLock);
  const confirmedLock = await readPidLock(pidPath);
  if (
    !confirmedLock ||
    !isSamePidLock(existingLock, confirmedLock) ||
    isPidLockOwnerRunning(confirmedLock)
  ) {
    throw new PidLockError("PID lock changed while checking whether it was abandoned");
  }

  // A stale pid file that is already gone is the state this wants.
  await unlink(pidPath).catch(() => {});
  return "cleared";
}

async function removeEmptyPidLock(pidPath: string): Promise<void> {
  try {
    if ((await stat(pidPath)).size === 0) await unlink(pidPath);
  } catch (error) {
    if (!isErrnoException(error) || error.code !== "ENOENT") throw error;
  }
}

async function writeNewPidLock(pidPath: string, lockInfo: PidLockInfo): Promise<void> {
  let fd;
  try {
    fd = await open(pidPath, "wx");
    await fd.write(JSON.stringify(lockInfo));
  } catch (error) {
    if (!isErrnoException(error) || error.code !== "EEXIST") {
      throw error;
    }

    const raceLock = await readPidLock(pidPath);
    if (raceLock) {
      throw new PidLockError(
        `Another Hoorse daemon is already running (PID ${raceLock.pid})`,
        raceLock,
      );
    }
    throw new PidLockError("Failed to acquire PID lock due to race condition");
  } finally {
    await fd?.close();
  }
}

/**
 * Takes the daemon lock for `hoorseHome`. Resolves to the lock it replaced when that lock's owner
 * had stopped without removing it, and to null otherwise.
 */
export async function acquirePidLock(
  hoorseHome: string,
  listen: string | null,
  options?: AcquirePidLockOptions,
): Promise<PidLockInfo | null> {
  const pidPath = getPidFilePath(hoorseHome);

  ensurePrivateDirectory(hoorseHome);

  const existingLock = await readPidLock(pidPath);
  const handoff = existingLock !== null && existingLock.pid === options?.replaces;
  if (handoff) await waitForExit(existingLock.pid);

  const lockOwnerPid = resolveOwnerPid(options?.ownerPid);
  if (existingLock) {
    const result = await clearExistingPidLock(pidPath, existingLock, lockOwnerPid);
    if (result === "already_owned") {
      return null;
    }
  } else {
    await removeEmptyPidLock(pidPath);
  }

  const lockInfo: PidLockInfo = {
    pid: lockOwnerPid,
    startedAt: handoff ? existingLock.startedAt : new Date().toISOString(),
    hostname: getHostName(),
    uid: process.getuid?.() ?? 0,
    listen,
  };

  await writeNewPidLock(pidPath, lockInfo);
  return handoff ? null : existingLock;
}

async function readPidLockFromHandle(fd: FileHandle): Promise<PidLockInfo | null> {
  try {
    const { size } = await fd.stat();
    if (size === 0) {
      return null;
    }
    const content = Buffer.alloc(size);
    const { bytesRead } = await fd.read(content, 0, size, 0);
    return parsePidLockInfo(JSON.parse(content.subarray(0, bytesRead).toString("utf-8")));
  } catch {
    return null;
  }
}

async function readPidLockFromHandleWithRetry(fd: FileHandle): Promise<PidLockInfo | null> {
  for (let attempt = 0; attempt < PID_LOCK_READ_RETRY_ATTEMPTS; attempt += 1) {
    const lock = await readPidLockFromHandle(fd);
    if (lock) {
      return lock;
    }
    if (attempt < PID_LOCK_READ_RETRY_ATTEMPTS - 1) {
      await new Promise((resolve) => setTimeout(resolve, PID_LOCK_READ_RETRY_DELAY_MS));
    }
  }
  return null;
}

export async function updatePidLock(
  hoorseHome: string,
  patch: { listen: string; serverId: string } | { listen: null; serverId: null },
  options?: { ownerPid?: number },
): Promise<void> {
  const pidPath = getPidFilePath(hoorseHome);
  const lockOwnerPid = resolveOwnerPid(options?.ownerPid);
  const fd = await open(pidPath, "r+");
  try {
    const existingLock = await readPidLockFromHandleWithRetry(fd);
    if (!existingLock) {
      throw new PidLockError("Cannot update PID lock: invalid lock file");
    }
    if (existingLock.pid !== lockOwnerPid) {
      throw new PidLockError(
        `Cannot update PID lock owned by PID ${existingLock.pid}`,
        existingLock,
      );
    }

    const updatedLock: PidLockInfo = {
      ...existingLock,
      ...patch,
    };
    await fd.truncate(0);
    await fd.writeFile(JSON.stringify(updatedLock));
  } finally {
    await fd.close();
  }
}

export async function releasePidLock(
  hoorseHome: string,
  options?: { ownerPid?: number; startedAt?: string },
): Promise<void> {
  const pidPath = getPidFilePath(hoorseHome);
  const lockOwnerPid = resolveOwnerPid(options?.ownerPid);
  try {
    const content = await readFile(pidPath, "utf-8");
    const lock = parsePidLockInfo(JSON.parse(content));
    if (
      lock?.pid === lockOwnerPid &&
      (options?.startedAt === undefined || lock.startedAt === options.startedAt)
    ) {
      await unlink(pidPath);
    }
  } catch {
    // Ignore errors - lock may already be gone
  }
}

export async function getPidLockInfo(hoorseHome: string): Promise<PidLockInfo | null> {
  const pidPath = getPidFilePath(hoorseHome);
  return readPidLock(pidPath);
}
