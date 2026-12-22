import { constants, promises as fs, type BigIntStats } from "fs";
import type { FileHandle } from "fs/promises";
import path from "path";
import {
  NOT_A_DIRECTORY_CODE,
  PATH_NOT_FOUND_CODE,
  type FileExplorerErrorCode,
} from "@hoorse/protocol/file-explorer-error-codes";
import { expandUserPath, resolvePathFromBase } from "../path-utils.js";
import { resolveTrashCommand, trashEntry, type FileDeleteEnvironment } from "./trash.js";
import { errorCode } from "../../utils/errno.js";
import { getErrorMessage } from "@hoorse/protocol/error-utils";

type ExplorerEntryKind = "file" | "directory";
type ExplorerFileKind = "text" | "image" | "binary";

export interface ReadFileParams {
  root: string;
  relativePath: string;
}

export type ExplorerFileVersion =
  | {
      status: "ready";
      cwd: string;
      path: string;
      size: number;
      modifiedAt: string;
      revision: string;
      kind: ExplorerFileKind;
      mimeType: string;
    }
  | { status: "missing"; cwd: string; path: string }
  | { status: "error"; cwd: string; path: string; error: string };

interface FileExplorerEntry {
  name: string;
  path: string;
  kind: ExplorerEntryKind;
  // 0.1.4 peers require this; drop when the floor passes 0.1.4.
  size: number;
  modifiedAt: string;
}

export interface FileExplorerDirectory {
  path: string;
  entries: FileExplorerEntry[];
}

export interface FileExplorerFileStream {
  path: string;
  kind: ExplorerFileKind;
  encoding: "utf-8" | "binary";
  mimeType: string;
  size: number;
  modifiedAt: string;
  revision: string;
  chunks: AsyncIterable<Uint8Array>;
}

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);
const BINARY_EXTENSIONS = new Set([".pdf", ".zip", ".gz", ".mp3", ".mp4", ".woff2"]);
const FILE_TYPE_SAMPLE_BYTES = 8192;
const FILE_EXPLORER_STREAM_CHUNK_BYTES = 256 * 1024;
const READ_FILE_OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW;
const ACCESS_OUTSIDE_WORKSPACE_MESSAGE = "Access outside of the folder is not allowed";

function fileRevision(stats: BigIntStats): string {
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}`;
}

interface ScopedPathParams {
  root: string;
  relativePath?: string;
}

interface ScopedPath {
  requestedPath: string;
  resolvedPath: string;
}

const REQUESTED_PATH_MESSAGES: Record<FileExplorerErrorCode, string> = {
  [NOT_A_DIRECTORY_CODE]: "Requested path is not a directory",
  [PATH_NOT_FOUND_CODE]: "Requested path does not exist",
};

/**
 * A request named a path that is the wrong kind or isn't there: a listing of a file, or a listing
 * or read of a path that doesn't exist. The app asks about paths it is unsure of, such as a chat
 * link's target, so this is the answer to that question and not a daemon failure.
 */
export class RequestedPathError extends Error {
  constructor(readonly code: FileExplorerErrorCode) {
    super(REQUESTED_PATH_MESSAGES[code]);
    this.name = "RequestedPathError";
  }
}

/**
 * Runs `operation` on a path `resolveScopedPath` has already placed inside an existing workspace,
 * so a missing entry, or a parent that is a file, means the requested path isn't there. A
 * workspace whose own folder is gone fails inside `resolveScopedPath` and stays a plain error.
 */
async function forRequestedPath<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") throw new RequestedPathError(PATH_NOT_FOUND_CODE);
    throw error;
  }
}

function openRequestedFile(filePath: ScopedPath): Promise<FileHandle> {
  return forRequestedPath(() => openFileForRead(filePath.resolvedPath));
}

export async function streamExplorerFile(
  { root, relativePath, maxBytes }: ReadFileParams & { maxBytes?: number },
  consume: (file: FileExplorerFileStream) => Promise<void>,
): Promise<void> {
  const filePath = await resolveScopedPath({ root, relativePath });
  const handle = await openRequestedFile(filePath);

  try {
    const stats = await handle.stat({ bigint: true });
    if (!stats.isFile()) {
      throw new Error("Requested path is not a file");
    }

    const advertisedSize = Number(stats.size);
    if (maxBytes && advertisedSize > maxBytes) {
      throw new Error("File is too large to display");
    }
    const advertisedRevision = fileRevision(stats);
    const { kind, mimeType } = await sniffFileType(handle, filePath.resolvedPath, advertisedSize);

    await consume({
      path: normalizeRelativePath({ root, targetPath: filePath.requestedPath }),
      kind,
      encoding: kind === "binary" ? "binary" : "utf-8",
      mimeType,
      size: advertisedSize,
      modifiedAt: stats.mtime.toISOString(),
      revision: advertisedRevision,
      chunks: readFileHandleChunks(handle, advertisedSize, advertisedRevision),
    });
  } finally {
    await handle.close();
  }
}

async function isFileHandleBinary(handle: FileHandle, advertisedSize: number): Promise<boolean> {
  if (advertisedSize === 0) return false;

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let position = 0;
  let suspiciousBytes = 0;
  while (position < advertisedSize) {
    const block = Buffer.allocUnsafe(
      Math.min(FILE_EXPLORER_STREAM_CHUNK_BYTES, advertisedSize - position),
    );
    const { bytesRead } = await handle.read(block, 0, block.byteLength, position);
    if (bytesRead === 0) {
      throw new Error("File changed during transfer");
    }
    const bytes = block.subarray(0, bytesRead);
    const suspicious = suspiciousByteCount(bytes);
    if (suspicious === Infinity) return true;
    suspiciousBytes += suspicious;
    try {
      decoder.decode(bytes, { stream: true });
    } catch {
      return true;
    }
    position += bytesRead;
  }

  try {
    decoder.decode();
  } catch {
    return true;
  }
  return suspiciousBytes / advertisedSize > 0.3;
}

async function* readFileHandleChunks(
  handle: FileHandle,
  advertisedSize: number,
  advertisedRevision: string,
): AsyncIterable<Uint8Array> {
  let position = 0;
  while (position < advertisedSize) {
    const chunk = Buffer.allocUnsafe(
      Math.min(FILE_EXPLORER_STREAM_CHUNK_BYTES, advertisedSize - position),
    );
    const { bytesRead } = await handle.read(chunk, 0, chunk.byteLength, position);
    if (bytesRead === 0) {
      throw new Error("File changed during transfer");
    }
    position += bytesRead;
    yield chunk.subarray(0, bytesRead);
  }

  const finalStats = await handle.stat({ bigint: true });
  if (fileRevision(finalStats) !== advertisedRevision) {
    throw new Error("File changed during transfer");
  }
}

export type ExplorerFileStat =
  | { status: "ready"; revision: string }
  | { status: "missing" }
  | { status: "error"; error: string };

/** Stat-only version, without opening or reading the file, for observers checking for changes. */
export async function statExplorerFileVersion({
  root,
  relativePath,
}: ReadFileParams): Promise<ExplorerFileStat> {
  try {
    const filePath = await resolveScopedPath({ root, relativePath });
    const stats = await fs.stat(filePath.resolvedPath, { bigint: true });
    if (!stats.isFile()) {
      return { status: "error", error: "Requested path is not a file" };
    }
    return { status: "ready", revision: fileRevision(stats) };
  } catch (error) {
    if (isMissingEntryError(error)) return { status: "missing" };
    return {
      status: "error",
      error: getErrorMessage(error),
    };
  }
}

export async function getExplorerFileVersion({
  root,
  relativePath,
}: ReadFileParams): Promise<ExplorerFileVersion> {
  const cwd = expandUserPath(root);
  try {
    const filePath = await resolveScopedPath({ root, relativePath });
    const handle = await openFileForRead(filePath.resolvedPath);
    try {
      const stats = await handle.stat({ bigint: true });
      if (!stats.isFile()) {
        return { status: "error", cwd, path: relativePath, error: "Requested path is not a file" };
      }
      const type = await sniffFileType(handle, filePath.resolvedPath);
      return {
        status: "ready",
        cwd,
        path: normalizeRelativePath({ root, targetPath: filePath.requestedPath }),
        size: Number(stats.size),
        modifiedAt: stats.mtime.toISOString(),
        revision: fileRevision(stats),
        kind: type.kind,
        mimeType: type.mimeType,
      };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (isMissingEntryError(error)) {
      return { status: "missing", cwd, path: relativePath };
    }
    return {
      status: "error",
      cwd,
      path: relativePath,
      error: getErrorMessage(error),
    };
  }
}

/** What a path is, without opening it. */
export async function statExplorerEntry({
  root,
  relativePath,
}: ReadFileParams): Promise<ExplorerEntryKind> {
  const filePath = await resolveScopedPath({ root, relativePath });
  const stats = await forRequestedPath(() => fs.stat(filePath.resolvedPath));
  return stats.isDirectory() ? "directory" : "file";
}

export async function resolveExplorerFilePath({
  root,
  relativePath,
}: ReadFileParams): Promise<string> {
  return (await resolveScopedPath({ root, relativePath })).resolvedPath;
}

export function fileIdentity(stats: BigIntStats): string {
  return `${stats.dev}:${stats.ino}`;
}

export async function getDownloadableFileInfo({ root, relativePath }: ReadFileParams): Promise<{
  path: string;
  absolutePath: string;
  fileName: string;
  mimeType: string;
  size: number;
  fileId: string;
}> {
  const filePath = await resolveScopedPath({ root, relativePath });
  const handle = await openRequestedFile(filePath);

  try {
    const stats = await handle.stat({ bigint: true });

    if (!stats.isFile()) {
      throw new Error("Requested path is not a file");
    }

    const { mimeType } = await sniffFileType(handle, filePath.resolvedPath);

    return {
      path: normalizeRelativePath({ root, targetPath: filePath.requestedPath }),
      absolutePath: filePath.resolvedPath,
      fileName: path.basename(filePath.requestedPath),
      mimeType,
      size: Number(stats.size),
      fileId: fileIdentity(stats),
    };
  } finally {
    await handle.close();
  }
}

/** Add project's Create folder. */
export interface ExplorerCreateDirectoryParams {
  root: string;
  parentPath: string;
  name: string;
}

export type ExplorerEntryMutationResult =
  | { status: "ok"; path: string }
  | { status: "error"; error: string };

export async function createExplorerDirectory({
  root,
  parentPath,
  name,
}: ExplorerCreateDirectoryParams): Promise<ExplorerEntryMutationResult> {
  const trimmedName = name.trim();
  if (!trimmedName || trimmedName === "." || trimmedName === "..") {
    return { status: "error", error: "Invalid name" };
  }
  if (trimmedName.includes("/") || trimmedName.includes("\\")) {
    return { status: "error", error: "Name cannot contain path separators" };
  }

  try {
    const parent = await resolveScopedPath({ root, relativePath: parentPath });
    const parentStats = await fs.stat(parent.resolvedPath);
    if (!parentStats.isDirectory()) {
      return { status: "error", error: "Parent path is not a directory" };
    }
    const targetPath = path.join(parent.resolvedPath, trimmedName);
    await fs.mkdir(targetPath);
    return {
      status: "ok",
      path: normalizeRelativePath({
        root,
        targetPath: path.join(parent.requestedPath, trimmedName),
      }),
    };
  } catch (error) {
    if (errorCode(error) === "EEXIST") {
      return { status: "error", error: `"${trimmedName}" already exists` };
    }
    return { status: "error", error: entryMutationErrorMessage(error) };
  }
}

/**
 * Files' Delete: moves a file, symlink or folder (with everything in it) to the Trash when the
 * platform's command is available, else deletes it permanently; never the root or outside it.
 */
export interface ExplorerDeleteEntryParams {
  root: string;
  relativePath: string;
}

export type ExplorerEntryDeleteResult =
  | { status: "ok"; path: string; absolutePath: string }
  | { status: "error"; error: string };

export async function deleteExplorerEntry(
  { root, relativePath }: ExplorerDeleteEntryParams,
  environment: FileDeleteEnvironment = {},
): Promise<ExplorerEntryDeleteResult> {
  try {
    const workspacePath = expandUserPath(root);
    const canonicalRoot = await fs.realpath(workspacePath);
    const requestedPath = resolvePathFromBase(workspacePath, relativePath);
    assertWithinWorkspace(workspacePath, requestedPath);
    if (requestedPath === workspacePath) throw new Error("Cannot delete the project root");
    const parentPath = path.dirname(requestedPath);
    assertWithinWorkspace(workspacePath, parentPath);
    const canonicalParent = await fs.realpath(parentPath);
    assertWithinWorkspace(canonicalRoot, canonicalParent);
    const targetPath = path.join(canonicalParent, path.basename(requestedPath));
    if (targetPath === canonicalRoot) throw new Error("Cannot delete the project root");
    const stats = await fs.lstat(targetPath);
    if (stats.isSymbolicLink()) {
      // A link that points outside the folder is refused; one that stays inside is removed as a link.
      // A broken one leads nowhere, and its own folder was checked above.
      const linkedPath = await fs.realpath(targetPath).catch((error: unknown) => {
        if (isMissingEntryError(error)) return null;
        throw error;
      });
      if (linkedPath !== null) assertWithinWorkspace(canonicalRoot, linkedPath);
    } else {
      const canonicalTarget = await fs.realpath(targetPath);
      if (canonicalTarget === canonicalRoot) throw new Error("Cannot delete the project root");
      assertWithinWorkspace(canonicalRoot, canonicalTarget);
    }
    const trashCommand = await resolveTrashCommand(environment);
    if (trashCommand) {
      const failure = await trashEntry(trashCommand, targetPath, environment);
      if (failure) return { status: "error", error: failure };
    } else {
      await fs.rm(targetPath, { recursive: true, force: false });
    }
    return {
      status: "ok",
      path: normalizeRelativePath({ root: workspacePath, targetPath: requestedPath }),
      absolutePath: targetPath,
    };
  } catch (error) {
    if (isMissingEntryError(error))
      return { status: "error", error: "Requested path does not exist" };
    return { status: "error", error: getErrorMessage(error) };
  }
}

function entryMutationErrorMessage(error: unknown): string {
  if (errorCode(error) === "ENAMETOOLONG") {
    return "The file or folder name is too long. Use a shorter name.";
  }
  return getErrorMessage(error);
}

async function resolveScopedPath({
  root,
  relativePath = ".",
}: ScopedPathParams): Promise<ScopedPath> {
  const workspacePath = expandUserPath(root);
  const requestedPath = resolvePathFromBase(workspacePath, relativePath);
  assertWithinWorkspace(workspacePath, requestedPath);
  const canonicalRoot = await fs.realpath(workspacePath);
  try {
    const canonicalPath = await fs.realpath(requestedPath);
    assertWithinWorkspace(canonicalRoot, canonicalPath);
    return { requestedPath, resolvedPath: canonicalPath };
  } catch (error) {
    if (isMissingEntryError(error)) return { requestedPath, resolvedPath: requestedPath };
    throw error;
  }
}

function assertWithinWorkspace(root: string, candidate: string): void {
  const relative = path.relative(root, candidate);
  const isOutsideWorkspace =
    relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  if (isOutsideWorkspace) throw new Error(ACCESS_OUTSIDE_WORKSPACE_MESSAGE);
}

async function openFileForRead(filePath: string): Promise<FileHandle> {
  return fs.open(filePath, READ_FILE_OPEN_FLAGS);
}

function isMissingEntryError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP";
}

function normalizeRelativePath({ root, targetPath }: { root: string; targetPath: string }): string {
  const normalizedRoot = expandUserPath(root);
  const normalizedTarget = expandUserPath(targetPath);
  const relative = path.relative(normalizedRoot, normalizedTarget);
  return relative === "" ? "." : relative.split(path.sep).join("/");
}

/** Control bytes other than tab, newline and carriage return, DEL included; Infinity at a NUL. */
function suspiciousByteCount(bytes: Uint8Array): number {
  let count = 0;
  for (const byte of bytes) {
    if (byte === 0) return Infinity;
    if ((byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) || byte === 127) count += 1;
  }
  return count;
}

async function sniffFileType(
  handle: FileHandle,
  resolvedPath: string,
  advertisedSize?: number,
): Promise<{ kind: ExplorerFileKind; mimeType: string }> {
  const ext = path.extname(resolvedPath).toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) return { kind: "image", mimeType: Bun.file(resolvedPath).type };
  if (BINARY_EXTENSIONS.has(ext)) return { kind: "binary", mimeType: Bun.file(resolvedPath).type };
  // Streams check the whole file; metadata only samples the prefix.
  const binary =
    advertisedSize === undefined
      ? await binaryPrefix(handle)
      : await isFileHandleBinary(handle, advertisedSize);
  return binary
    ? { kind: "binary", mimeType: "application/octet-stream" }
    : { kind: "text", mimeType: ext === ".json" ? "application/json" : "text/plain" };
}

async function binaryPrefix(handle: FileHandle) {
  const sample = Buffer.alloc(FILE_TYPE_SAMPLE_BYTES);
  const { bytesRead } = await handle.read(sample, 0, sample.length, 0);
  const chunk = sample.subarray(0, bytesRead);
  return (
    (chunk.length > 0 && suspiciousByteCount(chunk) / chunk.length > 0.3) ||
    !isValidUtf8Prefix(chunk)
  );
}

/** A sample can end inside a multi-byte character, so only a complete invalid sequence fails. */
function isValidUtf8Prefix(buffer: Buffer): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buffer, { stream: true });
    return true;
  } catch {
    return false;
  }
}
