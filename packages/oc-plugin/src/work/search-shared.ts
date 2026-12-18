// The composer's `#` shortcut: the shapes of `work.search` and `work.resolve` and the limits both keep.
// Pure and dependency-free like ./shared.ts (which re-exports this), so the plugin, Hoorse's protocol
// package and the app read one copy.
import type { GhStatus, LinkKind, LinkStateName } from "./shared.js";

export const HASH_SEARCH = {
  /** Repositories one search reads. A folder can hold up to `REPO_SCAN.maxRepos` checkouts; the first of these, by path, are read. */
  maxRepos: 24,
  /** Open issues and, separately, open pull requests one repository's list holds: its newest. */
  listPerKind: 50,
  /** Rows one answer carries. */
  maxItems: 30,
  /** Numbers one `work.resolve` call reads. */
  maxNumbers: 8,
  /** The longest number a `#N` takes (`#10000000` is text). */
  maxDigits: 7,
  /** How long a repository's open list, and a number read on its own, are served without a new read. */
  listCacheMs: 30_000,
  refCacheMs: 60_000,
  /** Reads in flight at once, across repositories. */
  pool: 6,
  /** The whole `work.search` call; the RPC tunnel allows more. */
  searchBudgetMs: 12_000,
  /** The whole `work.resolve` call: a send waits for it only as long as the app's own bound. */
  resolveBudgetMs: 5_000,
} as const;

/** One open issue or pull request, or the issue or pull request a number names. */
export interface HashItem {
  /** `owner/repo`, as GitHub spells it. */
  repo: string;
  number: number;
  kind: LinkKind;
  state: LinkStateName;
  title: string;
  /** `https://github.com/owner/repo/issues/671` (`/pull/` for a pull request). */
  url: string;
}

/** Whose repositories a search reads: a session's folder, or a folder of the host (a New session draft has no session yet). */
export type WorkSearchScope = { sessionID: string } | { folder: string };

export type WorkSearchRequest = WorkSearchScope & {
  /** What follows the `#`: empty, digits (a number's start) or a word (a title's part). */
  query: string;
};

export interface WorkSearchResponse {
  /** Not "ok": nothing was read, and `items` is empty. */
  gh: GhStatus;
  /** GitHub repositories found in the session's folder. 0 with `gh: "ok"` means the folder has none. */
  repos: number;
  /** Of those, how many this answer read (at most `HASH_SEARCH.maxRepos`). */
  searched: number;
  /** Of those it read, how many it could not: they add nothing. */
  failed: number;
  /** The newest open issues and pull requests first, a typed number's own item before them; at most `HASH_SEARCH.maxItems`. */
  items: HashItem[];
}

export interface WorkResolveRequest {
  sessionID: string;
  /** At most `HASH_SEARCH.maxNumbers`. */
  numbers: number[];
}

export interface WorkResolveResponse {
  gh: GhStatus;
  /** GitHub repositories found in the session's folder. */
  repos: number;
  /**
   * Every number was read in every repository, none skipped for the cap on repositories, none unreadable
   * or cut short: a number with one item in `refs` is that repository's alone.
   */
  complete: boolean;
  /** Per number (as a decimal string), every repository that has it. A number nobody has, or that could not be read, is absent. */
  refs: Record<string, HashItem[]>;
}
