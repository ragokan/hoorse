// Folders list first, then by name; names sort with compareText (QuickJS has no localeCompare).
import { compareText } from "../../../core/collate";

export interface ExplorerEntry {
  name: string;
  /** Folder-relative (`src/index.ts`). */
  path: string;
  kind: "file" | "directory";
  size: number;
  modifiedAt: string;
}

export interface ExplorerDirectory {
  /** Folder-relative; `.` is the root. */
  path: string;
  entries: ExplorerEntry[];
}

/** A listing that a later refresh replaced while it was in flight. */
export const DIRECTORY_LISTING_INVALIDATED = Symbol("directory-listing-invalidated");
export type DirectoryListingResult = ExplorerDirectory | null | typeof DIRECTORY_LISTING_INVALIDATED;

const MAX_AUTO_EXPANDED_DIRECTORY_DEPTH = 5;

export interface ExplorerTreeRow {
  entry: ExplorerEntry;
  depth: number;
}

type RestoredExpandedPaths = string[] | typeof DIRECTORY_LISTING_INVALIDATED;

export function isHiddenExplorerPath(path: string): boolean {
  return path.split("/").some((segment) => segment !== "." && segment !== ".." && segment.startsWith("."));
}

export function filterVisibleExplorerEntries(entries: ExplorerEntry[], showHiddenFiles: boolean): ExplorerEntry[] {
  if (showHiddenFiles) return entries;
  return entries.filter((entry) => !entry.name.startsWith("."));
}

export function flattenExplorerTree(input: {
  directories: ReadonlyMap<string, ExplorerDirectory>;
  expandedPaths: ReadonlySet<string>;
  showHiddenFiles: boolean;
}): ExplorerTreeRow[] {
  const { directories, expandedPaths, showHiddenFiles } = input;
  const root = directories.get(".");
  if (!root) return [];
  const rows: ExplorerTreeRow[] = [];
  const pending = rowsForDirectory(root, 0, showHiddenFiles).reverse();
  while (pending.length > 0) {
    const row = pending.pop();
    if (!row) break;
    rows.push(row);
    const entry = row.entry;
    if (entry.kind !== "directory" || !expandedPaths.has(entry.path)) continue;
    const childDirectory = directories.get(entry.path);
    if (!childDirectory) continue;
    const childRows = rowsForDirectory(childDirectory, row.depth + 1, showHiddenFiles);
    for (let index = childRows.length - 1; index >= 0; index -= 1) pending.push(childRows[index]!);
  }
  return rows;
}

export async function restoreExpandedDirectories(input: {
  rootDirectory: ExplorerDirectory;
  persistedExpandedPaths: ReadonlySet<string>;
  showHiddenFiles: boolean;
  requestDirectoryListing: (path: string) => Promise<DirectoryListingResult>;
}): Promise<RestoredExpandedPaths> {
  const restoredPaths = ["."];
  const restoredPathSet = new Set(restoredPaths);
  let parentDirectories = [input.rootDirectory];
  for (let depth = 1; depth <= MAX_AUTO_EXPANDED_DIRECTORY_DEPTH; depth += 1) {
    const pathsToRequest: string[] = [];
    for (const directory of parentDirectories) {
      for (const entry of filterVisibleExplorerEntries(directory.entries, input.showHiddenFiles)) {
        const persisted = entry.kind === "directory" && input.persistedExpandedPaths.has(entry.path);
        if (persisted && !restoredPathSet.has(entry.path)) {
          pathsToRequest.push(entry.path);
          restoredPathSet.add(entry.path);
        }
      }
    }
    if (pathsToRequest.length === 0) break;
    const requested = await Promise.all(pathsToRequest.map((path) => input.requestDirectoryListing(path)));
    if (requested.includes(DIRECTORY_LISTING_INVALIDATED)) return DIRECTORY_LISTING_INVALIDATED;
    parentDirectories = [];
    for (const directory of requested) {
      if (!directory || directory === DIRECTORY_LISTING_INVALIDATED) continue;
      restoredPaths.push(directory.path);
      parentDirectories.push(directory);
    }
  }
  return restoredPaths;
}

export function showHiddenFilesAndRestoreExpandedDirectories(input: {
  rootDirectory: ExplorerDirectory;
  persistedExpandedPaths: ReadonlySet<string>;
  showHiddenFiles: () => void;
  requestDirectoryListing: (path: string) => Promise<DirectoryListingResult>;
}): Promise<RestoredExpandedPaths> {
  input.showHiddenFiles();
  return restoreExpandedDirectories({ ...input, showHiddenFiles: true });
}

export function reconcileRestoredExpandedPaths(input: {
  persistedExpandedPaths: ReadonlySet<string>;
  currentExpandedPaths: ReadonlySet<string>;
  restoredExpandedPaths: RestoredExpandedPaths;
}): string[] {
  const { persistedExpandedPaths, currentExpandedPaths, restoredExpandedPaths } = input;
  if (restoredExpandedPaths === DIRECTORY_LISTING_INVALIDATED) return Array.from(currentExpandedPaths);
  const reconciled = new Set(restoredExpandedPaths);
  for (const path of persistedExpandedPaths) if (!currentExpandedPaths.has(path)) reconciled.delete(path);
  for (const path of currentExpandedPaths) if (!persistedExpandedPaths.has(path)) reconciled.add(path);
  return Array.from(reconciled);
}

export function setExpandedDirectoryPath(input: {
  currentExpandedPaths: readonly string[];
  directoryPath: string;
  expanded: boolean;
}): string[] {
  const next = new Set(input.currentExpandedPaths);
  if (input.expanded) next.add(input.directoryPath);
  else next.delete(input.directoryPath);
  return Array.from(next);
}

function rowsForDirectory(directory: ExplorerDirectory, depth: number, showHiddenFiles: boolean): ExplorerTreeRow[] {
  return filterVisibleExplorerEntries(directory.entries, showHiddenFiles)
    .toSorted(compareExplorerEntries)
    .map((entry) => ({ entry, depth }));
}

/** Folders first, then by name. */
export function compareExplorerEntries(a: ExplorerEntry, b: ExplorerEntry): number {
  if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
  return compareText(a.name, b.name);
}

/** Locate an entry by listing its ancestors through the same reads as the tree. */
export async function loadExplorerReveal(input: {
  path: string;
  expand: boolean;
  requestDirectoryListing: (path: string) => Promise<DirectoryListingResult>;
  isCurrent: () => boolean;
}): Promise<string[] | null> {
  const segments = input.path === "." ? [] : input.path.split("/");
  const ancestors = ["."];
  for (let depth = 1; depth < segments.length; depth += 1) ancestors.push(segments.slice(0, depth).join("/"));
  let listing: ExplorerDirectory | null = null;
  for (const path of ancestors) {
    const result = await input.requestDirectoryListing(path);
    if (!input.isCurrent() || !result || result === DIRECTORY_LISTING_INVALIDATED) return null;
    listing = result;
  }
  if (input.path === ".") return ancestors;
  const entry = listing?.entries.find((item) => item.path === input.path);
  if (!entry) return null;
  if (input.expand && entry.kind === "directory") {
    const result = await input.requestDirectoryListing(input.path);
    if (!input.isCurrent() || !result || result === DIRECTORY_LISTING_INVALIDATED) return null;
    ancestors.push(input.path);
  }
  return ancestors;
}

/**
 * Files Refresh: re-lists the expanded directories (and the root), and drops the cached
 * listing of every other directory. Expanding a directory only fetches when it has no
 * cached listing, so keeping a collapsed directory's old listing would show it as it was
 * before the refresh.
 */
export async function refreshExplorerDirectories(input: {
  expandedPaths: ReadonlySet<string>;
  showHiddenFiles: boolean;
  requestDirectoryListing: (path: string) => Promise<DirectoryListingResult>;
  invalidateDirectoryListings: (retainedPaths: readonly string[]) => void;
}): Promise<null> {
  const directoryPaths = Array.from(input.expandedPaths).filter((path) => input.showHiddenFiles || !isHiddenExplorerPath(path));
  if (!directoryPaths.includes(".")) directoryPaths.unshift(".");
  input.invalidateDirectoryListings(directoryPaths);
  await Promise.all(directoryPaths.map((path) => input.requestDirectoryListing(path)));
  return null;
}

export function isExplorerPathWithin(candidatePath: string, parentPath: string): boolean {
  return candidatePath === parentPath || candidatePath.startsWith(`${parentPath}/`);
}