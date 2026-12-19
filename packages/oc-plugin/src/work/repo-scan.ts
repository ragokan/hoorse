// Discovery of the checkouts inside a folder that is not itself a work tree. Bounded by REPO_SCAN:
// depth 2, 64 checkouts, 2000 directories visited, hidden folders and node_modules skipped,
// discovered list cached 5 minutes. The home directory, its ancestors and `/` are never scanned.
// A linked worktree (its `.git` is a file pointing into another repository's `.git/worktrees/…`) is
// found too but is not a checkout: it carries `linkedTo`, does not count toward the 64, and the
// caller folds it into its main repository.
import type { Dirent } from "node:fs";
import { readdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, parse, relative, resolve } from "node:path";
import { workCache } from "./cache.js";
import { REPO_SCAN } from "./shared.js";
import { parseWorktreePointer, type WorktreeMain } from "./repo-worktrees.js";

export interface ScannedCheckout {
  /** Absolute path of the checkout root (the folder holding `.git`). */
  path: string;
  /** The checkout folder's name. */
  name: string;
  /** Path relative to the scanned folder, with `/` separators. */
  rel: string;
  /** Set for a linked worktree: the main repository it belongs to. Absent for a real checkout. */
  linkedTo?: WorktreeMain;
}

interface Bounds {
  found: ScannedCheckout[];
  /** Real checkouts in `found` (linked worktrees are not counted against the cap). */
  repos: number;
  visited: number;
  /** A bound stopped the walk with directories still unread. */
  truncated: boolean;
}

function compareNames(a: Dirent, b: Dirent): number {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

/** Called only with another directory waiting, so a bound that is met means the walk is cut short. */
function reached(bounds: Bounds): boolean {
  const done = bounds.repos >= REPO_SCAN.maxRepos || bounds.visited >= REPO_SCAN.maxVisited;
  if (done) bounds.truncated = true;
  return done;
}

/** The main repository a linked worktree at `dir` points to; undefined for a submodule or an unreadable pointer. */
async function readLinkedTo(dir: string): Promise<WorktreeMain | undefined> {
  let text: string;
  try {
    text = await readFile(join(dir, ".git"), "utf8");
  } catch {
    return undefined;
  }
  const pointer = parseWorktreePointer(dir, text);
  if (!pointer) return undefined;
  return { ...pointer, root: await canonicalPath(pointer.root) };
}

/** Walk one folder to the depth REPO_SCAN allows. A checkout is a folder holding `.git`; below it we do not descend. */
async function walk(
  dir: string,
  rel: string,
  depth: number,
  bounds: Bounds,
  signal?: AbortSignal,
): Promise<void> {
  if (reached(bounds)) return;
  signal?.throwIfAborted();
  bounds.visited++;
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    // Unreadable or vanished: contributes no checkouts.
    return;
  }
  const dotGit = depth > 0 ? entries.find((entry) => entry.name === ".git") : undefined;
  if (dotGit) {
    const found: ScannedCheckout = { path: join(dir), name: basename(dir), rel };
    const linkedTo = dotGit.isFile() ? await readLinkedTo(dir) : undefined;
    if (linkedTo) found.linkedTo = linkedTo;
    else bounds.repos++;
    bounds.found.push(found);
    return;
  }
  if (depth >= REPO_SCAN.maxDepth) return;
  const children = entries
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        !(REPO_SCAN.skip as readonly string[]).includes(entry.name),
    )
    .toSorted(compareNames);
  for (const child of children) {
    if (reached(bounds)) return;
    const childRel = rel === "" ? child.name : `${rel}/${child.name}`;
    await walk(join(dir, child.name), childRel, depth + 1, bounds, signal);
  }
}

/** Resolve symlinks when the path exists; otherwise the absolute lexical path. */
export async function canonicalPath(path: string): Promise<string> {
  const resolved = resolve(path);
  try {
    return await realpath(resolved);
  } catch {
    return resolved;
  }
}

/** The home directory to guard: `HOME` when set (tests point it at a temporary folder). */
export function homeDirectory(): string {
  return process.env.HOME || homedir();
}

function sameOrInside(parent: string, child: string): boolean {
  if (parent === child) return true;
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * True for a filesystem root, the home directory, or an ancestor of home. Such a folder is never
 * scanned and never accepted as a work-tree root (a dotfiles repo at `$HOME`, say).
 */
export async function isGuardedFolder(folder: string): Promise<boolean> {
  if (!folder) return true;
  const real = await canonicalPath(folder);
  if (real === parse(real).root) return true;
  return sameOrInside(real, await canonicalPath(homeDirectory()));
}

async function walkFolder(folder: string, bounds: Bounds, signal?: AbortSignal): Promise<void> {
  if (!folder || (await isGuardedFolder(folder))) return;
  await walk(resolve(folder), "", 0, bounds, signal);
}

function newBounds(): Bounds {
  return { found: [], repos: 0, visited: 0, truncated: false };
}

export async function discoverCheckouts(
  folder: string,
  signal?: AbortSignal,
): Promise<ScannedCheckout[]> {
  const bounds = newBounds();
  await walkFolder(folder, bounds, signal);
  return bounds.found;
}

/**
 * `discoverCheckouts` for a caller that wants a partial answer: an aborted signal ends the walk with
 * what it found, and `truncated` says a bound or the signal cut it short. `visited` counts the
 * directories read.
 */
export async function walkCheckouts(
  folder: string,
  signal?: AbortSignal,
): Promise<{ found: ScannedCheckout[]; truncated: boolean; visited: number }> {
  const bounds = newBounds();
  try {
    await walkFolder(folder, bounds, signal);
  } catch (error) {
    if (!signal?.aborted) throw error;
    bounds.truncated = true;
  }
  return { found: bounds.found, truncated: bounds.truncated, visited: bounds.visited };
}

/** The folder's checkouts, discovered once per process and cached. A failed scan keeps the previous list. */
export async function scanCheckouts(
  folder: string,
  opts: { signal?: AbortSignal } = {},
): Promise<ScannedCheckout[]> {
  if (!folder || (await isGuardedFolder(folder))) return [];
  const root = resolve(folder);
  const key = `scan:${root}`;
  const read = await workCache().read<ScannedCheckout[]>(
    [key],
    async (missing) => {
      opts.signal?.throwIfAborted();
      const found = await discoverCheckouts(root, opts.signal);
      const values = new Map<string, ScannedCheckout[]>();
      for (const name of missing) values.set(name, found);
      return values;
    },
    REPO_SCAN.discoveryCacheMs,
  );
  return read.get(key)?.value ?? [];
}
