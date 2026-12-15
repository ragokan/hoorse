// Discovery of the checkouts inside a folder that is not itself a work tree. Bounded by REPO_SCAN:
// depth 2, 64 checkouts, hidden folders and node_modules skipped, discovered list cached 5 minutes.
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { workCache } from "./cache";
import { REPO_SCAN } from "./shared";

export interface ScannedCheckout {
  /** Absolute path of the checkout root (the folder holding `.git`). */
  path: string;
  /** The checkout folder's name. */
  name: string;
  /** Path relative to the scanned folder, with `/` separators. */
  rel: string;
}

function compareNames(a: Dirent, b: Dirent): number {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

/** Walk one folder to the depth REPO_SCAN allows. A checkout is a folder holding `.git`; below it we do not descend. */
async function walk(
  dir: string,
  rel: string,
  depth: number,
  found: ScannedCheckout[],
  signal?: AbortSignal,
): Promise<void> {
  if (found.length >= REPO_SCAN.maxRepos) return;
  signal?.throwIfAborted();
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    // Unreadable or vanished: contributes no checkouts.
    return;
  }
  if (depth > 0 && entries.some((entry) => entry.name === ".git")) {
    found.push({ path: join(dir), name: basename(dir), rel });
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
    if (found.length >= REPO_SCAN.maxRepos) return;
    const childRel = rel === "" ? child.name : `${rel}/${child.name}`;
    await walk(join(dir, child.name), childRel, depth + 1, found, signal);
  }
}

export async function discoverCheckouts(
  folder: string,
  signal?: AbortSignal,
): Promise<ScannedCheckout[]> {
  const found: ScannedCheckout[] = [];
  await walk(resolve(folder), "", 0, found, signal);
  return found;
}

/** The folder's checkouts, discovered once per process and cached. A failed scan keeps the previous list. */
export async function scanCheckouts(
  folder: string,
  opts: { signal?: AbortSignal } = {},
): Promise<ScannedCheckout[]> {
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
