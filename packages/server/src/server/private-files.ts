import { chmod, link, mkdir, open, realpath, rename, rm } from "node:fs/promises";
import { chmodSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const PRIVATE_DIRECTORY_MODE = 0o700;
export const PRIVATE_FILE_MODE = 0o600;

export interface PrivateModeFailure {
  /** Home-relative when under the home directory. */
  target: string;
  errorCode: string;
  mode: string;
}

type PrivateModeObserver = (failure: PrivateModeFailure) => void;

let observer: PrivateModeObserver | null = null;
const MAX_REMEMBERED_PATHS = 256;
const reportedPaths = new Set<string>();

/**
 * Where a failed chmod is reported: the daemon's logger once it exists. Without one the warning
 * goes to stderr, so a command-line run or an early bootstrap step is not silent either.
 */
export function observePrivateModeFailures(next: PrivateModeObserver | null): void {
  observer = next;
}

/** The path as the log shows it: home-relative, so the log carries no user name. */
export function describePrivatePath(target: string, home: string = homedir()): string {
  const resolved = path.resolve(target);
  if (home && (resolved === home || resolved.startsWith(home + path.sep))) {
    return `~${resolved.slice(home.length)}`;
  }
  return resolved;
}

function errorCodeOf(error: unknown): string {
  const code: unknown =
    typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,23}$/.test(code) ? code : "UNKNOWN";
}

// A "private" file that stays readable by others is worth one warning, but not a refusal: some
// filesystems reject chmod outright and the file must still be written. The record carries the
// path and the error code, never the error's message or any contents.
function reportPrivateModeFailure(target: string, mode: number, error: unknown): void {
  const errorCode = errorCodeOf(error);
  // Nothing exists to be exposed.
  if (errorCode === "ENOENT") return;
  const key = path.resolve(target);
  if (reportedPaths.has(key)) return;
  if (reportedPaths.size >= MAX_REMEMBERED_PATHS) {
    reportedPaths.delete(reportedPaths.values().next().value!);
  }
  reportedPaths.add(key);
  const failure: PrivateModeFailure = {
    target: describePrivatePath(target),
    errorCode,
    mode: mode.toString(8).padStart(4, "0"),
  };
  try {
    if (observer) observer(failure);
    else {
      process.stderr.write(
        `[private-files] could not restrict ${failure.target} to ${failure.mode} (${failure.errorCode})\n`,
      );
    }
  } catch {
    // Reporting must not turn a write that succeeded into one that failed.
  }
}

function applyPrivateMode(target: string, mode: number): void {
  try {
    chmodSync(target, mode);
  } catch (error) {
    reportPrivateModeFailure(target, mode, error);
  }
}

async function applyPrivateModeAsync(target: string, mode: number): Promise<void> {
  try {
    await chmod(target, mode);
  } catch (error) {
    reportPrivateModeFailure(target, mode, error);
  }
}

export function ensurePrivateDirectory(directoryPath: string): void {
  mkdirSync(directoryPath, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  applyPrivateMode(directoryPath, PRIVATE_DIRECTORY_MODE);
}

export function ensurePrivateFile(filePath: string): void {
  applyPrivateMode(filePath, PRIVATE_FILE_MODE);
}

export function writePrivateFileAtomicSync(
  filePath: string,
  data: string | NodeJS.ArrayBufferView,
): void {
  ensurePrivateDirectory(path.dirname(filePath));
  const destination = resolveSymlinkedFile(filePath);
  const temporary = path.join(
    path.dirname(destination),
    `.${path.basename(destination)}.${process.pid}.${crypto.randomUUID()}`,
  );
  try {
    writeFileSync(temporary, data, { mode: PRIVATE_FILE_MODE });
    renameSync(temporary, destination);
    ensurePrivateFile(destination);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

// Renaming onto a symlink replaces the link, so write to the file it points at.
function resolveSymlinkedFile(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return filePath;
    throw error;
  }
}

export async function ensurePrivateFileAsync(filePath: string): Promise<void> {
  await applyPrivateModeAsync(filePath, PRIVATE_FILE_MODE);
}

export async function writePrivateFileAtomic(filePath: string, data: string): Promise<void> {
  const directory = path.dirname(filePath);
  await mkdir(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  await applyPrivateModeAsync(directory, PRIVATE_DIRECTORY_MODE);
  const destination = await realpath(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return filePath;
    throw error;
  });
  const temporary = path.join(
    path.dirname(destination),
    `.${path.basename(destination)}.${process.pid}.${crypto.randomUUID()}`,
  );
  try {
    await writePrivateTempFile(temporary, data);
    await rename(temporary, destination);
    await ensurePrivateFileAsync(destination);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * Writes a complete private file only if none exists at `filePath`. Returns false, and leaves the
 * existing file alone, when another writer got there first.
 */
export async function createPrivateFileExclusive(filePath: string, data: string): Promise<boolean> {
  const directory = path.dirname(filePath);
  await mkdir(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  await applyPrivateModeAsync(directory, PRIVATE_DIRECTORY_MODE);
  const temporary = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}`,
  );
  try {
    await writePrivateTempFile(temporary, data, true);
    await ensurePrivateFileAsync(temporary);
    // A hard link publishes the finished file at once and fails if the name is taken.
    await link(temporary, filePath);
    await syncDirectory(directory);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    await rm(temporary, { force: true });
  }
}

async function writePrivateTempFile(temporary: string, data: string, sync = false): Promise<void> {
  const handle = await open(temporary, "wx", PRIVATE_FILE_MODE);
  try {
    await Bun.write(Bun.file(handle.fd), data);
    // On disk before the name exists, so a power loss cannot leave an empty file under it.
    if (sync) await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncDirectory(directory: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(directory, "r");
    await handle.sync();
  } catch {
    // Some filesystems cannot fsync a directory. The file's contents are already synced.
  } finally {
    await handle?.close();
  }
}
