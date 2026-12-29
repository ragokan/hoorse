// The agent folder's files as Trustme's own code changes them on the host: the files people attach (attachments.ts) and
// the files tools (tools.ts). An agent's computer can plant a link in the folders it writes, at any moment, and a turn's
// tool calls run at the same time. So the system call that opens or moves a file is the one that refuses a link on the
// way and a name that is taken: a check before it could be out of date (docs/trustme.md#files).
import { dlopen, read } from "bun:ffi";
import { constants, lstat, mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { extname, join } from "node:path";
import { getSystemErrorName } from "node:util";
import { protectedPath } from "../ardia/files";

/** open(2)'s O_NOFOLLOW_ANY on macOS, where Trustme's host runs: no step of the path may be a link. */
const NO_LINKS = 0x20000000;
/** renameatx_np(2)'s RENAME_EXCL and RENAME_NOFOLLOW_ANY. */
const NEW_NAME_NO_LINKS = 0x4 | 0x10;
const AT_FDCWD = -2;
/** unlinkat(2)'s AT_SYMLINK_NOFOLLOW_ANY. */
const UNLINK_NO_LINKS = 0x800;
const system = dlopen("/usr/lib/libSystem.B.dylib", {
  renameatx_np: { args: ["i32", "cstring", "i32", "cstring", "u32"], returns: "i32" },
  unlinkat: { args: ["i32", "cstring", "i32"], returns: "i32" },
  __error: { args: [], returns: "ptr" },
}).symbols;
const cPath = (path: string) => Buffer.from(`${path}\0`);

/** Where files_delete puts what it removes: out of the computer's reach, until `TRASH_DAYS` passed. */
export const TRASH = ".trash";
export const TRASH_DAYS = 30;
/** Where a chat's attachments go, a folder per day. */
export const UPLOADS = ["files", "uploads"] as const;
const MAX_SAME_NAME = 1000;
/** Bytes a file name may have, short of the 255 a Linux computer reads. */
const MAX_NAME_BYTES = 240;

const code = (error: unknown) =>
  error instanceof Error && "code" in error ? error.code : undefined;

/** What is at `path`, a link not followed; undefined when nothing is. */
export async function statOf(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (code(error) === "ENOENT") return undefined;
    throw error;
  }
}

const two = (value: number) => String(value).padStart(2, "0");
/** A day in the host's time zone, the household's: "2026-12-29". */
export function dayOf(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export class LinkInPath extends Error {}

/** The folder `parts` in `root`, each step a plain folder, made when missing. Throws LinkInPath at a link or a file. */
export async function plainFolder(
  root: string,
  parts: readonly string[],
  make: boolean,
): Promise<string> {
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    if (make)
      await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
        if (code(error) !== "EEXIST") throw error;
      });
    const info = await statOf(path);
    if (info && !info.isDirectory()) throw new LinkInPath(`${path} is not a plain folder`);
  }
  return path;
}

const failure = (name: string, path: string) =>
  Object.assign(new Error(`${name}: ${path}`), { code: name });

/** Moves a file or folder to a name that is free. EEXIST when it is taken, ELOOP when a step of either path is a link. */
export function renameNew(source: string, target: string): void {
  if (
    system.renameatx_np(AT_FDCWD, cPath(source), AT_FDCWD, cPath(target), NEW_NAME_NO_LINKS) === 0
  )
    return;
  const errno = system.__error();
  throw failure(errno ? getSystemErrorName(-read.i32(errno, 0)) : "EIO", target);
}

/** Makes a new file and fills it. EEXIST when the name is taken, ELOOP when a step of the path is a link. */
export async function writeNew(
  path: string,
  mode: number,
  fill: (file: FileHandle) => Promise<void>,
): Promise<void> {
  const { O_WRONLY, O_CREAT, O_EXCL } = constants;
  const file = await open(path, O_WRONLY | O_CREAT | O_EXCL | NO_LINKS, mode);
  try {
    await fill(file);
  } catch (error) {
    // The half-written file, unless a link now leads its path to another one.
    system.unlinkat(AT_FDCWD, cPath(path), UNLINK_NO_LINKS);
    throw error;
  } finally {
    await file.close();
  }
}

/** Copies one file to a name that is free, with renameNew's errors. */
export async function copyNew(source: string, target: string): Promise<void> {
  // O_NONBLOCK: a pipe in the file's place doesn't hold the open.
  const from = await open(source, constants.O_RDONLY | constants.O_NONBLOCK | NO_LINKS);
  try {
    const info = await from.stat();
    if (!info.isFile()) throw failure("EISDIR", source);
    const part = Buffer.allocUnsafe(1024 * 1024);
    await writeNew(target, info.mode & 0o777, async (to) => {
      for (;;) {
        const { bytesRead } = await from.read(part, 0, part.length, null);
        if (bytesRead === 0) return;
        await to.appendFile(part.subarray(0, bytesRead));
      }
    });
  } finally {
    await from.close();
  }
}

/** `name`, then "name (2)", "name (3)"…, each with the extension kept. */
function* sameNames(name: string): Generator<string> {
  yield name;
  const extension = extname(name);
  const stem = extension ? name.slice(0, -extension.length) : name;
  for (let n = 2; n <= MAX_SAME_NAME; n++) yield `${stem} (${n})${extension}`;
}

/** An attachment's own name as a file name in the folder: no path, no hidden file, nothing the host reads as instructions. */
export function uploadName(name: string): string {
  const last = name.normalize("NFC").split(/[/\\]/).at(-1) ?? "";
  const plain =
    last
      .replace(/\p{Cc}/gu, "")
      .trim()
      .replace(/^\.+/, "") || "file";
  const extension = extname(plain).length <= 16 ? extname(plain) : "";
  let stem = plain.slice(0, plain.length - extension.length);
  while (Buffer.byteLength(stem + extension) > MAX_NAME_BYTES)
    stem = stem.slice(0, -1).replace(/[\uD800-\uDBFF]$/, "");
  const kept = stem + extension;
  return protectedPath([...UPLOADS, kept]) ? kept + ".txt" : kept;
}

/**
 * Saves an attachment as files/uploads/<day>/<name> in the agent's folder `root` (a real path) and returns that path.
 * Nothing is overwritten: the same bytes under the same name are one file, others get "name (2)".
 */
export async function saveUpload(
  root: string,
  day: string,
  name: string,
  bytes: Uint8Array,
): Promise<string> {
  const parts = [...UPLOADS, day];
  const folder = await plainFolder(root, parts, true);
  for (const candidate of sameNames(uploadName(name))) {
    const path = join(folder, candidate);
    try {
      await writeNew(path, 0o600, (file) => file.writeFile(bytes));
      return [...parts, candidate].join("/");
    } catch (error) {
      if (code(error) !== "EEXIST") throw error;
      const info = await statOf(path);
      if (info?.isFile() && info.size === bytes.byteLength && (await readFile(path)).equals(bytes))
        return [...parts, candidate].join("/");
    }
  }
  throw new Error(`${name}: too many files with this name today`);
}

/** Moves (or copies) one entry inside `root`; the target's parents are made, and nothing is overwritten. */
export async function moveEntry(
  root: string,
  from: readonly string[],
  to: readonly string[],
  copy: boolean,
): Promise<void> {
  const source = join(await plainFolder(root, from.slice(0, -1), false), from.at(-1)!);
  const target = join(await plainFolder(root, to.slice(0, -1), true), to.at(-1)!);
  if (copy) await copyNew(source, target);
  else renameNew(source, target);
}

/** Moves one entry to .trash/<day>/ and returns where it is now. */
export async function trashEntry(
  root: string,
  parts: readonly string[],
  now = Date.now(),
): Promise<string> {
  const day = dayOf(now);
  for (const name of sameNames(parts.at(-1)!))
    try {
      await moveEntry(root, parts, [TRASH, day, name], false);
      return [TRASH, day, name].join("/");
    } catch (error) {
      if (code(error) !== "EEXIST") throw error;
    }
  throw new Error(`${parts.join("/")}: too many deleted files with this name today`);
}

/** Removes for good what was deleted over TRASH_DAYS ago. */
export async function emptyOldTrash(root: string, now = Date.now()): Promise<void> {
  const trash = await plainFolder(root, [TRASH], false);
  const oldest = dayOf(now - TRASH_DAYS * 86_400_000);
  for (const day of await readdir(trash).catch(() => []))
    if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day < oldest)
      await rm(join(trash, day), { recursive: true, force: true });
}
