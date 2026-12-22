// The Files explorer's state, outside any component so a tab that remounts keeps it:
// - per folder: the cached listings, the pending request, the error and the selected entry;
// - the explorer preferences: hidden files and expanded paths per folder (persisted under
//   @hoorse:files/explorer);
// - reveal requests.
import { Storage, signal } from "nsh";
import type { HostStore } from "../../../core";
import { openInSidePanel, type SidePanelScope } from "../../../app";
import { toExplorerPath, escapeExplorerPath } from "../logic/paths";
import {
  DIRECTORY_LISTING_INVALIDATED,
  isExplorerPathWithin,
  type DirectoryListingResult,
  type ExplorerDirectory,
} from "../logic/tree";

export const EXPLORER_STORAGE_KEY = "@hoorse:files/explorer";

export interface ExplorerState {
  directories: ReadonlyMap<string, ExplorerDirectory>;
  isLoading: boolean;
  pendingRequest: { path: string; mode: "list" } | null;
  lastError: string | null;
  selectedEntryPath: string | null;
  listingGeneration: number;
}

function createExplorerState(): ExplorerState {
  return {
    directories: new Map(),
    isLoading: false,
    pendingRequest: null,
    lastError: null,
    selectedEntryPath: null,
    listingGeneration: 0,
  };
}

/** The key of a folder's explorer state and expanded paths (buildFolderExplorerStateKey). */
export function explorerKey(scope: SidePanelScope): string {
  return `${scope.hostId}:${scope.folder}`;
}

const explorers = signal<ReadonlyMap<string, ExplorerState>>(new Map());

export function explorerState(key: string): ExplorerState | undefined {
  return explorers().get(key);
}

function updateExplorerState(key: string, updater: (prev: ExplorerState) => ExplorerState): ExplorerState {
  const next = new Map(explorers());
  const updated = updater(next.get(key) ?? createExplorerState());
  next.set(key, updated);
  explorers.set(next);
  return updated;
}

export function selectExplorerEntry(scope: SidePanelScope, path: string | null): void {
  updateExplorerState(explorerKey(scope), (state) => (state.selectedEntryPath === path ? state : { ...state, selectedEntryPath: path }));
}

/** Drops a deleted entry from every cached listing and its folder from the tree, with its descendants. */
export function dropExplorerEntry(scope: SidePanelScope, path: string): void {
  if (!path || path === ".") return;
  const key = explorerKey(scope);
  updateExplorerState(key, (state) => {
    let changed = false;
    const directories = new Map<string, ExplorerDirectory>();
    for (const [directoryPath, directory] of state.directories) {
      if (isExplorerPathWithin(directoryPath, path)) {
        changed = true;
        continue;
      }
      const entries = directory.entries.filter((entry) => entry.path !== path);
      if (entries.length !== directory.entries.length) {
        changed = true;
        directories.set(directoryPath, { ...directory, entries });
      } else {
        directories.set(directoryPath, directory);
      }
    }
    const selected = state.selectedEntryPath && isExplorerPathWithin(state.selectedEntryPath, path) ? null : state.selectedEntryPath;
    if (selected !== state.selectedEntryPath) changed = true;
    return changed ? { ...state, directories, selectedEntryPath: selected } : state;
  });
  const expanded = expandedPathsFor(key);
  const remaining = [...expanded].filter((candidate) => !isExplorerPathWithin(candidate, path));
  if (remaining.length !== expanded.size) setExpandedPathsForFolder(key, remaining);
}

/**
 * Lists `path` (folder-relative) through the host and caches it (loadExplorerDirectory); null when it failed.
 * `lastError` is the root's alone: it takes the whole pane, which another folder's failure must not.
 */
export async function requestDirectoryListing(host: HostStore | undefined, scope: SidePanelScope, rawPath: string): Promise<DirectoryListingResult> {
  const key = explorerKey(scope);
  const path = rawPath && rawPath.length > 0 ? rawPath : ".";
  const folder = scope.folder;
  const root = path === ".";
  const initial = updateExplorerState(key, (state) => ({
    ...state,
    isLoading: true,
    lastError: root ? null : state.lastError,
    pendingRequest: { path, mode: "list" },
  }));
  const generation = initial.listingGeneration;
  try {
    if (!folder) throw new Error("Folder is unavailable");
    if (!host || !host.connected()) throw new Error("Host is not connected");
    const listing = await host.files.list(folder, escapeExplorerPath(path));
    const directory: ExplorerDirectory = {
      path: toExplorerPath(listing.path, folder),
      entries: listing.entries.map((entry) => ({
        name: entry.name,
        path: toExplorerPath(entry.path, folder),
        kind: entry.kind,
      })),
    };
    let accepted = false;
    updateExplorerState(key, (state) => {
      if (state.listingGeneration !== generation) return state;
      accepted = true;
      const directories = new Map(state.directories);
      directories.set(directory.path, directory);
      return { ...state, directories, isLoading: false, lastError: root ? null : state.lastError, pendingRequest: null };
    });
    return accepted ? directory : DIRECTORY_LISTING_INVALIDATED;
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : "Failed to list directory";
    let invalidated = false;
    updateExplorerState(key, (state) => {
      if (state.listingGeneration !== generation) {
        invalidated = true;
        return state;
      }
      return { ...state, isLoading: false, lastError: root ? message : state.lastError, pendingRequest: null };
    });
    return invalidated ? DIRECTORY_LISTING_INVALIDATED : null;
  }
}

/** Refresh invalidates earlier replies as well as listings of collapsed folders. */
export function invalidateDirectoryListings(scope: SidePanelScope, retainedPaths: readonly string[]): void {
  const retained = new Set(retainedPaths);
  updateExplorerState(explorerKey(scope), (state) => ({
    ...state,
    listingGeneration: state.listingGeneration + 1,
    directories: new Map([...state.directories].filter(([path]) => retained.has(path))),
    isLoading: false,
    pendingRequest: null,
    lastError: null,
  }));
}

// ---- Preferences (stores/panel-store: explorerShowHiddenFiles, expandedPathsByFolder)

export interface ExplorerPrefs {
  showHiddenFiles: boolean;
  expandedPathsByFolder: Readonly<Record<string, readonly string[]>>;
}

const DEFAULT_PREFS: ExplorerPrefs = { showHiddenFiles: true, expandedPathsByFolder: {} };
const prefs = signal<ExplorerPrefs>(DEFAULT_PREFS);

export function explorerPrefs(): ExplorerPrefs {
  return prefs();
}

function setPrefs(next: ExplorerPrefs) {
  prefs.set(next);
  void Storage.setItem(EXPLORER_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
}

export function toggleExplorerShowHiddenFiles(): void {
  setPrefs({ ...prefs(), showHiddenFiles: !prefs().showHiddenFiles });
}

export type ExpandedPathsUpdate = readonly string[] | ((current: readonly string[]) => readonly string[]);

/** The folder's expanded paths; `.` when none are saved. */
export function expandedPathsFor(key: string): ReadonlySet<string> {
  const saved = prefs().expandedPathsByFolder[key];
  return new Set(saved && saved.length > 0 ? saved : ["."]);
}

export function setExpandedPathsForFolder(key: string, update: ExpandedPathsUpdate): void {
  const current = prefs().expandedPathsByFolder[key] ?? ["."];
  const next = typeof update === "function" ? update(current) : update;
  setPrefs({ ...prefs(), expandedPathsByFolder: { ...prefs().expandedPathsByFolder, [key]: [...next] } });
}

let loaded = false;
/** Reads the saved preferences once. */
export async function loadExplorerPrefs(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const raw = await Storage.getItem(EXPLORER_STORAGE_KEY);
    if (!raw) return;
    const value = JSON.parse(raw) as Partial<ExplorerPrefs> | null;
    if (!value || typeof value !== "object") return;
    const expanded: Record<string, string[]> = {};
    if (value.expandedPathsByFolder && typeof value.expandedPathsByFolder === "object") {
      for (const [key, paths] of Object.entries(value.expandedPathsByFolder)) {
        if (Array.isArray(paths)) expanded[key] = paths.filter((p): p is string => typeof p === "string");
      }
    }
    prefs.set({
      // Absent (never toggled) keeps the default on (panel-store explorerShowHiddenFiles: true);
      // only a stored false hides dotfiles.
      showHiddenFiles: value.showHiddenFiles !== false,
      // Paths expanded before the load finished win over the saved ones.
      expandedPathsByFolder: { ...expanded, ...prefs().expandedPathsByFolder },
    });
  } catch {
    // A corrupt value: keep the defaults.
  }
}

// ---- Reveal requests

export interface RevealRequest {
  path: string;
  expand: boolean;
}

const revealRequests = signal<Readonly<Record<string, RevealRequest>>>({});

export function revealRequest(key: string): RevealRequest | undefined {
  return revealRequests()[key];
}

export function consumeRevealRequest(key: string, request: RevealRequest): void {
  const current = revealRequests();
  if (current[key] !== request) return;
  const { [key]: _consumed, ...rest } = current;
  revealRequests.set(rest);
}

/**
 * Records a reveal request for the folder's Files tab: its tree lists and expands the ancestors, selects
 * the entry and scrolls to it once the tab shows. Doesn't open the tab (the `files.reveal` handler:
 * the shell opens it).
 */
export function requestReveal(scope: SidePanelScope, path: string, expand = false): void {
  revealRequests.set({ ...revealRequests(), [explorerKey(scope)]: { path, expand } });
}

/** Shows `path` (folder-relative) in the folder's Files tab, expanding its ancestors. */
export function revealInFiles(scope: SidePanelScope, path: string, expand = false): void {
  requestReveal(scope, path, expand);
  openInSidePanel({ scope, target: { kind: "files" } });
}