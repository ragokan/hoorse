// Start session from a Board item (docs/board.md § Start session, PLAN §1.9 and §1.10): which folder holds the item's
// repository, then create the session up front, link the item in its Work card, fill its composer without sending, and open it.
import { untracked } from "nsh";
import type { BoardItem } from "@hoorse/protocol/board";
import { navigate, route } from "../../../app";
import { isCompact } from "../../../app/platform/form-factor";
import { errorMessage, useCore, worktreeOwner, type Core, type HostStore } from "../../../core";
import { toast } from "../../../ui";
import { resolvePermissions } from "../../composer/logic/agent-controls";
import { prefillSessionDraft } from "../../composer/draft";
import { loadNewSessionPreferences, rememberedSelection } from "../../new-session/preferences";
import { BOARD_OUTDATED, boardApi, boardFailure } from "../api";
import { ensureFolders, folderRepos, foldersLoading, repoOfRef } from "../folders";
import { boardPrefs, startFolderKey, updateBoardPrefs } from "../prefs";

const TITLE_MAX = 80;

type StartItem = Pick<BoardItem, "ref" | "kind" | "number" | "title" | "url">;

// ---- which folder ----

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

/** How long the "in the composer as a reference" hint shows once the session opens. */
const START_HINT_MS = 4_000;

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

  // An error toast stays up: the hint below would replace it.
  let failed = false;
  let linked = false;
  try {
    await boardApi(host).link({ sessionID: session.id, ref: item.ref, kind: item.kind, title: item.title });
    linked = true;
  } catch (error) {
    const failure = boardFailure(error);
    const reason = failure.kind === "outdated" ? BOARD_OUTDATED : failure.message;
    failed = true;
    toast.error(`Couldn't link #${item.number} in the Work card: ${reason}`);
  }

  try {
    await prefillSessionDraft(hostId, session.id, startPrompt(item));
  } catch (error) {
    failed = true;
    toast.error(`Couldn't fill the prompt: ${errorMessage(error)}`);
  }

  // A phone's item sheet closes first: Back from the session lands on the list, not on the sheet.
  const here = route();
  if (here.kind === "board" && here.item && isCompact()) {
    const { item: _item, ...list } = here;
    navigate(list, { replace: true });
  }
  navigate({ kind: "session", hostId, sessionId: session.id });
  // The composer holds only "#N (url)": say the agent reads the rest itself.
  if (!failed)
    toast.show(`The ${item.kind === "pr" ? "pull request" : "issue"} is in the composer as a reference. The agent reads it with gh.`, { durationMs: START_HINT_MS });
  return { sessionId: session.id, linked };
}
