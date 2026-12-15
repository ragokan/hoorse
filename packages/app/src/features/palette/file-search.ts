// Folder file search for the Command Center: the folder's `file.find` (the Core's
// `HostStore.findFiles`), debounced 100 ms, 100 results, opened in the side panel. Tests swap the
// searcher with `setFolderFileSearcher`.
import { effect, signal } from "nsh";
import { openInSidePanel } from "../../app";
import { errorMessage, type HostStore } from "../../core";

export const FILE_SEARCH_DEBOUNCE_MS = 100;
export const FILE_SEARCH_LIMIT = 100;

export interface FolderFileSearchEntry {
  path: string;
  name: string;
  directory: string;
}

export function describeFolderFilePath(path: string): FolderFileSearchEntry {
  const normalized = path.replace(/\\/g, "/");
  const separator = normalized.lastIndexOf("/");
  return {
    path: normalized,
    name: separator >= 0 ? normalized.slice(separator + 1) : normalized,
    directory: separator >= 0 ? normalized.slice(0, separator) : "",
  };
}

export type FolderFileSearcher = (input: {
  host: HostStore;
  directory: string;
  query: string;
  limit: number;
  signal: AbortSignal;
}) => Promise<readonly string[]>;

/** `file.find` (`GET /api/fs/find`, files only) through the Core. */
const coreFileFind: FolderFileSearcher = async ({ host, directory, query, limit, signal }) =>
  (await host.findFiles(directory, query, { limit, type: "file", signal })).map((entry) => entry.path);

let searcher: FolderFileSearcher = coreFileFind;

/** Replaces the file searcher (tests and fixtures); returns a function that restores the previous one. */
export function setFolderFileSearcher(next: FolderFileSearcher): () => void {
  const previous = searcher;
  searcher = next;
  return () => {
    searcher = previous;
  };
}

/** Escape a leading tilde, which the file service reserves for the host home (explorer-paths.ts). */
function escapeExplorerPath(path: string): string {
  return path === "~" || path.startsWith("~/") ? `./${path}` : path;
}

export interface FolderFileSearchSource {
  host: HostStore | undefined;
  /** The folder searched (the route's directory). */
  directory: string | undefined;
  /** The side panel's folder, where files open. */
  panelDirectory: string | undefined;
  hostId: string;
  sessionID: string | null;
}

/**
 * The source's `useFolderFileSearch`, as signals: call in a component body. Results of the previous
 * query stay while the next one loads.
 */
export function createFolderFileSearch(input: {
  enabled: () => boolean;
  query: () => string;
  source: () => FolderFileSearchSource;
}) {
  const entries = signal<readonly FolderFileSearchEntry[]>([]);
  const loading = signal(false);
  const error = signal<string | null>(null);
  let sourceKey: string | null = null;

  effect(() => {
    const source = input.source();
    const key = source.host && source.directory ? `${source.hostId}\0${source.sessionID}\0${source.directory}` : null;
    const enabled = input.enabled() && key !== null;
    const query = input.query();
    if (!enabled || !source.host || !source.directory) {
      sourceKey = null;
      entries.set([]);
      loading.set(false);
      error.set(null);
      return;
    }
    if (sourceKey !== key) entries.set([]);
    sourceKey = key;
    loading.set(true);
    error.set(null);
    let cancelled = false;
    const abort = new AbortController();
    const host = source.host;
    const directory = source.directory;
    const run = async () => {
      try {
        const paths = await searcher({ host, directory, query, limit: FILE_SEARCH_LIMIT, signal: abort.signal });
        if (cancelled) return;
        entries.set(paths.map(describeFolderFilePath));
        loading.set(false);
      } catch (failure) {
        if (cancelled) return;
        entries.set([]);
        loading.set(false);
        error.set(errorMessage(failure).replace(/ requestType=\S+(?: code=\S+)?$/, ""));
      }
    };
    const timer = setTimeout(() => void run(), query.trim() ? FILE_SEARCH_DEBOUNCE_MS : 0);
    return () => {
      cancelled = true;
      abort.abort();
      clearTimeout(timer);
    };
  });

  return {
    entries: () => entries(),
    loading: () => loading(),
    error: () => error(),
    available: () => Boolean(input.source().directory || input.source().sessionID),
    openFile(path: string) {
      const source = input.source();
      const folder = source.panelDirectory ?? source.directory;
      if (!source.hostId || !folder) return;
      openInSidePanel({ scope: { hostId: source.hostId, folder, sessionId: source.sessionID ?? null }, target: { kind: "file", path: escapeExplorerPath(path) } });
    },
  };
}
