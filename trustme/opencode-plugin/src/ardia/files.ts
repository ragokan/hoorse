// Files that pass between the agent folder and the browser, with the same rules as the file
// tools: upload takes a plain file inside the agent folder (never a link, a protected name,
// memory/ or run/); download, pdf and screenshot only write paths inside the folder (not .claude/,
// CLAUDE.md, AGENTS.md or .mcp.json; no link on the way).
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { extname, isAbsolute, join, relative } from "node:path";

const MAX_BROWSER_FILE_BYTES = 200 * 1024 * 1024;
// Controls are single UTF-16 units, so scanning units finds them all.
const unsafeName = (part: string) =>
  part.split("").some((unit) => unit.charCodeAt(0) < 32 || unit === "\\");
// In lower case: the Mac's file system takes "Memory" and "agents.md" for the same files.
const PROTECTED_NAMES = new Set([
  "claude.md",
  "claude.local.md",
  "agents.md",
  ".mcp.json",
  "opencode.json",
  "opencode.jsonc",
]);
// A Git or Mercurial config can name a command the host runs.
const PROTECTED_FOLDERS = new Set([
  ".claude",
  ".opencode",
  ".agents",
  ".git",
  ".hg",
  "memory",
  "run",
]);

export class BrowserFileError extends Error {
  constructor(readonly reason: "upload" | "output" | "missing" | "large") {
    super(reason);
  }
}

/** A name as a case-insensitive file system compares it: up first, since "ſ" and "K" (Kelvin) only fold that way. */
const folded = (name: string) => name.toUpperCase().toLowerCase();

/** Whether a path in the agent folder (its parts) is one only Trustme writes: instructions, settings, memory. */
export function protectedPath(parts: readonly string[]): boolean {
  if (parts.length === 0) return true;
  if (PROTECTED_FOLDERS.has(folded(parts[0]))) return true;
  return PROTECTED_NAMES.has(folded(parts[parts.length - 1]));
}

export function folderParts(folder: string, input: string): string[] {
  let path = input;
  if (isAbsolute(path)) {
    const rel = relative(folder, path);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new BrowserFileError("output");
    path = rel;
  }
  path = path.replace(/^(\.\/)+/, "");
  const parts = path.split("/");
  if (
    !path ||
    path.startsWith("~") ||
    parts.some((part) => !part || part === "." || part === ".." || unsafeName(part))
  )
    throw new BrowserFileError("output");
  return parts;
}

async function lstatOrUndefined(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** No symbolic link on the way to the path, and each existing parent is a plain directory. */
async function checkPlainPath(root: string, parts: readonly string[]): Promise<void> {
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstatOrUndefined(current);
    if (!info) return;
    if (info.isSymbolicLink()) throw new BrowserFileError("output");
    if (index < parts.length - 1 && !info.isDirectory()) throw new BrowserFileError("output");
    if (index === parts.length - 1 && !info.isFile()) throw new BrowserFileError("output");
  }
}

async function folderRoot(folder: string): Promise<string> {
  try {
    return await realpath(folder);
  } catch {
    throw new BrowserFileError("output");
  }
}

export async function stageUpload(
  folder: string,
  input: string,
  sessionDir: string,
): Promise<string> {
  const parts = folderParts(folder, input);
  if (protectedPath(parts)) throw new BrowserFileError("upload");
  const root = await folderRoot(folder);
  try {
    await checkPlainPath(root, parts);
    const source = join(root, ...parts);
    const info = await lstat(source);
    if (!info.isFile()) throw new BrowserFileError("upload");
    const dir = join(sessionDir, "uploads", crypto.randomUUID());
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const copy = join(dir, parts[parts.length - 1]);
    await copyFile(source, copy);
    return copy;
  } catch (error) {
    if (error instanceof BrowserFileError) throw error;
    throw new BrowserFileError("upload");
  }
}

export interface PlannedOutput {
  readonly parts: readonly string[];
  readonly shown: string;
  readonly privatePath: string;
}

export async function planOutput(
  folder: string,
  input: string,
  sessionDir: string,
): Promise<PlannedOutput> {
  const parts = folderParts(folder, input);
  if (protectedPath(parts)) throw new BrowserFileError("output");
  const root = await folderRoot(folder);
  await checkPlainPath(root, parts).catch(() => {
    throw new BrowserFileError("output");
  });
  const dir = join(sessionDir, "out");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const ext = extname(parts[parts.length - 1]);
  const suffix = /^\.[A-Za-z0-9]{1,10}$/.test(ext) ? ext.toLowerCase() : "";
  return {
    parts,
    shown: parts.join("/"),
    privatePath: join(dir, crypto.randomUUID() + suffix),
  };
}

async function takePrivate(path: string): Promise<Buffer | undefined> {
  const info = await lstatOrUndefined(path);
  if (!info) return undefined;
  if (!info.isFile() || info.nlink !== 1) throw new BrowserFileError("missing");
  if (info.size > MAX_BROWSER_FILE_BYTES) throw new BrowserFileError("large");
  const bytes = await readFile(path);
  await unlink(path).catch(() => null);
  return bytes;
}

export async function storeOutput(folder: string, output: PlannedOutput): Promise<boolean> {
  const bytes = await takePrivate(output.privatePath);
  if (bytes === undefined) return false;
  if (protectedPath(output.parts)) throw new BrowserFileError("output");
  const root = await folderRoot(folder);
  await checkPlainPath(root, output.parts);
  const target = join(root, ...output.parts);
  const parent = join(root, ...output.parts.slice(0, -1));
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const temporary = join(parent, ".trustme-" + crypto.randomUUID());
  await writeFile(temporary, bytes, { mode: 0o600, flag: "wx" });
  try {
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => null);
    throw error;
  }
  return true;
}
