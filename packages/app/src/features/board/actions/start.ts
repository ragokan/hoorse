// Start session from a Board item (docs/board.md § Start session, PLAN §1.9 and §1.10): which folder holds the item's
// repository, then create the session up front, link the item in its Work card, fill its composer without sending, and open it.
import { signal, untracked, type Signal } from "nsh";
import type { BoardItem, BoardFoldersResponse } from "@hoorse/protocol/board";
import { BOARD } from "@hoorse/protocol/board";
import { navigate, route } from "../../../app";
import { isCompact } from "../../../app/platform/form-factor";
import { errorMessage, useCore, worktreeOwner, type Core, type HostStore } from "../../../core";
import { toast } from "../../../ui";
import { resolvePermissions } from "../../composer/logic/agent-controls";
import { prefillSessionDraft } from "../../composer/draft";
import { loadNewSessionPreferences, rememberedSelection } from "../../new-session/preferences";
import { BOARD_OUTDATED, boardApi, boardFailure } from "../api";
import { boardPrefs, startFolderKey, updateBoardPrefs } from "../prefs";

/** How long a host's folder → repository answer is believed before the next ask. */
export const FOLDERS_CACHE_MS = 5 * 60_000;
/** A failed ask is tried again after this long. */
const FOLDERS_RETRY_MS = 30_000;
/** The newest sessions whose folders are asked about besides the projects'. */
const NEWEST_SESSIONS = 20;
const TITLE_MAX = 80;

type StartItem = Pick<BoardItem, "ref" | "kind" | "number" | "title" | "url">;

/** `owner/repo` of a canonical ref (`owner/repo#123`), lower-cased as `board.folders` lists it. */
export function repoOfRef(ref: string): string {
  const at = ref.lastIndexOf("#");
  return (at < 0 ? ref : ref.slice(0, at)).toLowerCase();
}

// ---- which folder ----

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

/**
 * The candidates for `repo`, best first: the folder remembered for this host and repo, then the one with the newest
 * session, then the shortest path (the wrapper beats the nested checkout), then by name.
 */
export function rankStartFolders(input: {
  /** folder → lower-cased `owner/repo` list, as `board.folders` answers. */
  repos: Readonly<Record<string, readonly string[]>>;
  repo: string;
  remembered?: string;
  /** folder → when its newest session was updated (epoch ms). */
  newest?: ReadonlyMap<string, number>;
}): string[] {
  const repo = input.repo.toLowerCase();
  const candidates = Object.keys(input.repos).filter((folder) => input.repos[folder]?.includes(repo));
  const newest = (folder: string) => input.newest?.get(folder) ?? 0;
  return candidates.sort(
    (a, b) =>
      Number(b === input.remembered) - Number(a === input.remembered) ||
      newest(b) - newest(a) ||
      a.length - b.length ||
      (a < b ? -1 : a > b ? 1 : 0),
  );
}

/** The folder a menu row shows second to its name: the parent path, the home folder as `~`. */
export function parentLabel(folder: string): string {
  const parent = folder.replace(/[\\/]+$/, "").replace(/[\\/][^\\/]*$/, "") || "/";
  return parent.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
}

// ---- the host's folder map, believed for 5 minutes ----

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

function askedFor(host: HostStore): string[] {
  const projects = host.projects();
  return askedFolders({
    projects,
    visible: host.recommendedProjectPaths(),
    sessionFolders: host
      .sessions()
      .slice(0, NEWEST_SESSIONS)
      .flatMap((info) => (info.location?.directory ? [info.location.directory] : [])),
  });
}

/**
 * Reads the host's folder map unless a fresh answer already covers the folders to ask: one `board.folders` call per
 * host per 5 minutes however many menus ask. The call stays quiet about failures (the menu shows its fallback).
 */
export function ensureFolders(host: HostStore): void {
  untracked(() => {
    const entry = foldersEntry(host);
    const state = entry.state();
    if (entry.inflight || state.phase === "outdated") return;
    const asked = askedFor(host);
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

const newestByFolder = new WeakMap<readonly unknown[], Map<string, number>>();

/** Per folder, when its newest non-archived session was updated: a worktree counts for its project's folder. */
function newestSessions(host: HostStore): ReadonlyMap<string, number> {
  const sessions = host.sessions();
  let map = newestByFolder.get(sessions);
  if (!map) {
    map = new Map();
    const projects = host.projects();
    for (const info of sessions) {
      const directory = info.location?.directory;
      if (!directory || info.time.archived !== undefined) continue;
      const folder = worktreeOwner(projects, directory)?.canonical ?? directory;
      // Newest first: the first session of a folder is its newest.
      if (!map.has(folder)) map.set(folder, info.time.updated);
    }
    newestByFolder.set(sessions, map);
  }
  return map;
}

export interface StartTarget {
  /** The folder "Start session in <folder>" opens, or null with no candidate. */
  folder: string | null;
  /** Every folder that holds the repository, best first. */
  candidates: string[];
  /** The host's folder map has not answered yet. */
  loading: boolean;
}

/** The ranked candidates for `repo` on a host (tracked). */
export function startTarget(host: HostStore, repo: string): StartTarget {
  const candidates = rankStartFolders({
    repos: folderRepos(host),
    repo,
    remembered: boardPrefs().startFolders[startFolderKey(host.id, repo)],
    newest: newestSessions(host),
  });
  return { folder: candidates[0] ?? null, candidates, loading: foldersLoading(host) };
}

// The Core startSession finds the host in: any component that asks for a start (the menu, useStartTarget) binds it.
let boundCore: Core | undefined;
export function bindStartCore(core: Core): void {
  boundCore = core;
}

/**
 * Where "Start session in <folder>" goes for `repo` on a host: read it in a binding (`target().folder`); it asks the
 * host once per 5 minutes however many rows ask, and `loading` is true until it answers.
 */
export function useStartTarget(hostId: string, repo: string): () => StartTarget {
  const core = useCore();
  bindStartCore(core);
  const host = core.host(hostId);
  if (host) ensureFolders(host);
  return () => {
    const current = core.host(hostId);
    return current ? startTarget(current, repo) : { folder: null, candidates: [], loading: false };
  };
}

/** A user's pick of a folder is remembered for this host and repository. */
export function rememberStartFolder(hostId: string, repo: string, folder: string): void {
  const key = startFolderKey(hostId, repo);
  const folders = boardPrefs().startFolders;
  if (folders[key] === folder) return;
  updateBoardPrefs({ startFolders: { ...folders, [key]: folder } });
}

// ---- the session ----

/** `#387 Fix the redirect`, at most 80 characters. */
export function sessionTitle(item: Pick<BoardItem, "number" | "title">): string {
  const title = `#${item.number} ${item.title}`.replace(/\s+/g, " ").trim();
  return title.length <= TITLE_MAX ? title : `${title.slice(0, TITLE_MAX - 1).trimEnd()}…`;
}

/** The composer's own `#N (url)` reference, then what to do with it; the user edits it before sending. */
export function startPrompt(item: Pick<BoardItem, "kind" | "number" | "url">): string {
  const reads = item.kind === "pr" ? "Read it, its review comments and its checks with gh" : "Read it and its comments with gh";
  return `Pick up #${item.number} (${item.url}). ${reads}, then work on it.`;
}

export interface StartInput {
  hostId: string;
  folder: string;
  item: StartItem;
  /** The host to create it on; found through the Core a menu or `useStartTarget` bound when absent. */
  host?: HostStore;
}

/**
 * Creates the session in `folder` up front (no prompt sent), links the item in its Work card, fills the composer with
 * the prompt without sending, and opens the session. A failed link keeps the session: a toast says why. A failed create
 * throws, and nothing else has happened.
 */
export async function startSession(input: StartInput): Promise<{ sessionId: string; linked: boolean }> {
  const host = input.host ?? boundCore?.host(input.hostId);
  if (!host) throw new Error("The host is not connected.");
  const { item, hostId, folder } = input;
  await loadNewSessionPreferences().catch(() => undefined);
  const selection = rememberedSelection(hostId);
  const session = await host.createSession({
    directory: folder,
    title: sessionTitle(item),
    permissions: resolvePermissions(undefined),
    ...(selection?.agent ? { agent: selection.agent } : {}),
    ...(selection?.model ? { model: selection.model } : {}),
  });

  let linked = false;
  try {
    await boardApi(host).link({ sessionID: session.id, ref: item.ref, kind: item.kind, title: item.title });
    linked = true;
  } catch (error) {
    const failure = boardFailure(error);
    const reason = failure.kind === "outdated" ? BOARD_OUTDATED : failure.message;
    toast.error(`Couldn't link #${item.number} in the Work card: ${reason}`);
  }

  try {
    await prefillSessionDraft(hostId, session.id, startPrompt(item));
  } catch (error) {
    toast.error(`Couldn't fill the prompt: ${errorMessage(error)}`);
  }

  // A phone's item sheet closes first: Back from the session lands on the list, not on the sheet.
  const here = route();
  if (here.kind === "board" && here.item && isCompact()) {
    const { item: _item, ...list } = here;
    navigate(list, { replace: true });
  }
  navigate({ kind: "session", hostId, sessionId: session.id });
  return { sessionId: session.id, linked };
}
