// The host's folder → GitHub repositories map (`board.folders`), believed for five minutes: Start session picks a folder
// from it, and the Sessions board resolves a bare #123 in a title through it (PLAN-v2 §1.4). Moved out of actions/start.ts.
import { signal, untracked, type Signal } from "nsh";
import type { BoardFoldersResponse } from "@hoorse/protocol/board";
import { BOARD } from "@hoorse/protocol/board";
import { errorMessage, worktreeOwner, type HostStore } from "../../core";
import { boardApi, boardFailure } from "./api";

/** How long a host's folder → repository answer is believed before the next ask. */
export const FOLDERS_CACHE_MS = 5 * 60_000;
/** A failed ask is tried again after this long. */
const FOLDERS_RETRY_MS = 30_000;
/** The newest sessions whose folders are asked about besides the projects'. */
const NEWEST_SESSIONS = 20;

/** `owner/repo` of a canonical ref (`owner/repo#123`), lower-cased as `board.folders` lists it. */
export function repoOfRef(ref: string): string {
  const at = ref.lastIndexOf("#");
  return (at < 0 ? ref : ref.slice(0, at)).toLowerCase();
}

interface AskedProject {
  id: string;
  canonical: string;
  sandboxes: readonly string[];
}

/**
 * The folders `board.folders` is asked about: the host's visible project folders, then the folders of its newest
 * sessions that are no project's worktree, at most `BOARD.maxFolders`. A worktree is its project's folder already.
 */
export function askedFolders(input: {
  projects: readonly AskedProject[];
  /** The project folders the host lists (hidden and throwaway ones left out). */
  visible: readonly string[];
  /** Folders of the newest sessions, newest first. */
  sessionFolders: readonly string[];
}): string[] {
  // The root folder is the "global" project's: nothing to scan for repositories.
  const out = new Set(input.visible.filter((folder) => folder !== "/"));
  for (const folder of input.sessionFolders) {
    if (out.size >= BOARD.maxFolders) break;
    if (!worktreeOwner(input.projects, folder)) out.add(folder);
  }
  return [...out].slice(0, BOARD.maxFolders);
}

type FoldersState =
  | { phase: "loading" }
  | { phase: "ready"; repos: Record<string, string[]>; asked: ReadonlySet<string>; at: number }
  | { phase: "outdated" }
  | { phase: "failed"; message: string; at: number };

interface FoldersEntry {
  state: Signal<FoldersState>;
  inflight: Promise<void> | null;
}

const folderMaps = new WeakMap<HostStore, FoldersEntry>();

function foldersEntry(host: HostStore): FoldersEntry {
  let entry = folderMaps.get(host);
  if (!entry) {
    entry = { state: signal<FoldersState>({ phase: "loading" }), inflight: null };
    folderMaps.set(host, entry);
  }
  return entry;
}

function askedFor(host: HostStore, extra: readonly string[]): string[] {
  const projects = host.projects();
  return askedFolders({
    projects,
    visible: host.recommendedProjectPaths(),
    sessionFolders: [
      ...extra,
      ...host
        .sessions()
        .slice(0, NEWEST_SESSIONS)
        .flatMap((info) => (info.location?.directory ? [info.location.directory] : [])),
    ],
  });
}

/**
 * Reads the host's folder map unless a fresh answer already covers the folders to ask: one `board.folders` call per
 * host per 5 minutes however many menus ask. The call stays quiet about failures (the menu shows its fallback). `extra`:
 * folders asked about besides the host's own (the Sessions board's), ahead of its newest sessions'.
 */
export function ensureFolders(host: HostStore, extra: readonly string[] = []): void {
  untracked(() => {
    const entry = foldersEntry(host);
    const state = entry.state();
    if (entry.inflight || state.phase === "outdated") return;
    const asked = askedFor(host, extra);
    const now = Date.now();
    if (state.phase === "ready" && now - state.at < FOLDERS_CACHE_MS && asked.every((folder) => state.asked.has(folder))) return;
    if (state.phase === "failed" && now - state.at < FOLDERS_RETRY_MS) return;
    if (asked.length === 0) return;
    entry.inflight = boardApi(host)
      .folders({ folders: asked })
      .then(
        (answer: BoardFoldersResponse) => {
          entry.state.set({ phase: "ready", repos: answer.repos ?? {}, asked: new Set(asked), at: Date.now() });
        },
        (error: unknown) => {
          const failure = boardFailure(error);
          entry.state.set(failure.kind === "outdated" ? { phase: "outdated" } : { phase: "failed", message: errorMessage(error), at: Date.now() });
        },
      )
      .finally(() => {
        entry.inflight = null;
      });
  });
}

/** Whether this host's plugin answers `board.folders` (false once it has refused it as an older host). */
export function foldersOutdated(host: HostStore): boolean {
  return foldersEntry(host).state().phase === "outdated";
}

/** The folder → repositories the host last answered (tracked); empty until it has. */
export function folderRepos(host: HostStore): Readonly<Record<string, readonly string[]>> {
  const state = foldersEntry(host).state();
  return state.phase === "ready" ? state.repos : {};
}

/** Whether the first answer is still on its way (tracked). */
export function foldersLoading(host: HostStore): boolean {
  return foldersEntry(host).state().phase === "loading";
}

/** The folder → repositories map of `host` (tracked), asking about `folders` too when the answer doesn't cover them. */
export function boardFolders(host: HostStore, folders: readonly string[]): Readonly<Record<string, readonly string[]>> {
  ensureFolders(host, folders);
  return folderRepos(host);
}
