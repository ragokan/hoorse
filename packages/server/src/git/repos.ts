// Repository discovery for the daemon's `git.repos` RPC: the repository containing a folder and the
// repositories nested inside it, bounded so a home-like folder with many checkouts stays cheap.
//
// Bounds: the Work card's REPO_SCAN values (depth <= 2, <= 64 repos, <= 2000 directories visited,
// skip hidden folders and node_modules; discovery cache 5 min, status cache 15 s), plus a truncated
// flag when a cap is hit. Submodules of a found repository count as nested repositories, marked
// `submodule`. The home folder, any ancestor of it and "/" are never scan roots or repository roots
// (a dotfiles repository at home is not treated as the work tree of the folders inside it).
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { GitRepo, GitReposPayload } from "@hoorse/protocol/git";
import { REPO_SCAN } from "@hoorse/protocol/work";
import { walkCheckouts, type ScannedCheckout } from "hoorse-oc-plugin/src/work/repo-scan.js";
import { refusedRootReason, runGit } from "./run.js";

/** Wall-clock budget for one scan: past it the scan stops and marks the result truncated. */
const SCAN_BUDGET_MS = 4_000;

/**
 * The home folder's real path (for the refusals below), or null when it cannot be resolved.
 * HOME is honoured first so a process (or a test) can name the home it serves; otherwise the
 * platform's home.
 */
async function realHome(): Promise<string | null> {
  const named = process.env.HOME && path.isAbsolute(process.env.HOME) ? process.env.HOME : null;
  try {
    return await realpath(named ?? homedir());
  } catch {
    return null;
  }
}

/**
 * True for "/", the home folder or an ancestor of home (or a system folder): never a scan root and
 * never accepted as a repository root. A work tree whose top level is home (a dotfiles repository)
 * therefore does not swallow the folders inside it.
 */
async function isRefusedRoot(directory: string): Promise<boolean> {
  return refusedRootReason(directory, await realHome()) !== null;
}

/** Gitlink paths (mode 160000) in a repository's index: its submodules. */
async function submodulePaths(root: string): Promise<string[]> {
  const listed = await runGit(root, ["--no-optional-locks", "ls-files", "--stage", "-z"]);
  if (listed.code !== 0) return [];
  const paths: string[] = [];
  for (const entry of listed.stdout.split("\0")) {
    if (!entry.startsWith("160000 ")) continue;
    const tab = entry.indexOf("\t");
    const subPath = tab === -1 ? "" : entry.slice(tab + 1);
    if (subPath) paths.push(subPath);
  }
  return paths;
}

/** A cheap repository summary: branch, detached state and changed-file count (no patches). */
async function summarize(
  root: string,
  base: { rel: string; containing?: boolean; submodule?: boolean },
): Promise<GitRepo | null> {
  const segments = root.split("/");
  const name = segments.findLast((part) => part.length > 0) ?? root;
  const [branch, status] = await Promise.all([
    // The full ref: git's short form of a branch a tag is named like is "heads/x".
    runGit(root, ["--no-optional-locks", "symbolic-ref", "--quiet", "HEAD"]),
    runGit(root, [
      "--no-optional-locks",
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
    ]),
  ]);
  if (status.code !== 0) return null;
  const ref = branch.code === 0 ? branch.stdout.trim() : "";
  const current = ref.replace(/^refs\/heads\//, "") || null;
  return {
    root,
    rel: base.rel,
    name,
    branch: current,
    detached: current === null,
    changed: status.stdout.split("\0").filter((entry) => entry.length > 0).length,
    ...(base.submodule ? { submodule: true } : {}),
    ...(base.containing ? { containing: true } : {}),
  };
}

interface DiscoveryCacheEntry {
  at: number;
  repos: GitRepo[];
  truncated: boolean;
}

const discoveryCache = new Map<string, DiscoveryCacheEntry>();
const statusCache = new Map<string, { at: number; repo: GitRepo }>();

/** Reads a cached list's old statuses again, a few repositories at a time, within a scan's budget. */
async function rereadStale(repos: readonly GitRepo[]): Promise<void> {
  const started = Date.now();
  const stale = repos.filter((repo) => {
    const known = statusCache.get(repo.root);
    return !known || started - known.at >= REPO_SCAN.statusCacheMs;
  });
  for (let i = 0; i < stale.length && Date.now() - started < SCAN_BUDGET_MS; i += 4) {
    await Promise.all(
      stale.slice(i, i + 4).map(async (repo) => {
        const summary = await summarize(repo.root, { rel: repo.rel });
        if (summary) statusCache.set(repo.root, { at: Date.now(), repo: summary });
      }),
    );
  }
}

/** Forgets the bounded caches (tests and daemon shutdown). */
export function clearRepoDiscoveryCache(): void {
  discoveryCache.clear();
  statusCache.clear();
}

/** The JSON cache key for a folder: its real path when it exists, else the raw string. */
async function cacheKey(directory: string): Promise<string> {
  try {
    return await realpath(directory);
  } catch {
    return directory;
  }
}

/** True when the folder has a .git entry (a directory or a worktree/submodule file). */
async function hasGitEntry(directory: string): Promise<boolean> {
  try {
    await Bun.file(path.join(directory, ".git")).stat();
    return true;
  } catch {
    return false;
  }
}

interface ScanState {
  resolved: string;
  started: number;
  repos: GitRepo[];
  truncated: boolean;
  seen: Set<string>;
  /** Directories visited by the nested walk and the submodule pass. */
  visited: number;
}

/** True when the budget, the repo cap or the visited-directory cap is exhausted. */
function scanStopped(state: ScanState): boolean {
  if (
    Date.now() - state.started >= SCAN_BUDGET_MS ||
    state.repos.length >= REPO_SCAN.maxRepos ||
    state.visited >= REPO_SCAN.maxVisited
  ) {
    state.truncated = true;
    return true;
  }
  return false;
}

/** Adds one repository (by its root) unless it is already listed or the cap has been reached. */
async function addRepo(
  state: ScanState,
  root: string,
  rel: string,
  flags: { containing?: boolean; submodule?: boolean },
): Promise<void> {
  if (state.seen.has(root)) return;
  if (scanStopped(state)) return;
  const summary = await summarize(root, { rel, ...flags });
  if (!summary) return;
  state.seen.add(root);
  state.repos.push(summary);
}

/** The repository containing the folder, resolved upward like plain git (a subfolder of a repo). */
async function addContainingRepo(state: ScanState): Promise<void> {
  const own = await runGit(state.resolved, ["--no-optional-locks", "rev-parse", "--show-toplevel"]);
  if (own.code !== 0 || !own.stdout.trim()) return;
  const root = await realpath(own.stdout.trim()).catch(() => null);
  // A dotfiles repository rooted at home (or "/") is not this folder's work tree: skip it so the
  // checkouts inside the folder are still discovered.
  if (!root || (await isRefusedRoot(root))) return;
  await addRepo(state, root, ".", { containing: true });
}

async function isSubmodule(root: string): Promise<boolean> {
  const result = await runGit(root, ["rev-parse", "--show-superproject-working-tree"]).catch(
    () => null,
  );
  return !!result && result.code === 0 && result.stdout.trim().length > 0;
}

/**
 * The checkouts below the folder, from oc-plugin's bounded walk (the Work card's too), listed
 * shallowest first as a breadth-first scan would. A found repository's own folders are not walked.
 */
async function addNestedRepos(state: ScanState): Promise<void> {
  const remaining = Math.max(0, SCAN_BUDGET_MS - (Date.now() - state.started));
  const walked = await walkCheckouts(state.resolved, AbortSignal.timeout(remaining));
  state.visited = walked.visited;
  if (walked.truncated) state.truncated = true;
  const depth = (checkout: ScannedCheckout) => checkout.rel.split("/").length;
  for (const checkout of walked.found.toSorted((a, b) => depth(a) - depth(b))) {
    if (scanStopped(state)) return;
    const submodule = await isSubmodule(checkout.path);
    await addRepo(state, checkout.path, checkout.rel, submodule ? { submodule: true } : {});
  }
}

/** Submodules of every repository found so far, up to REPO_SCAN.maxDepth levels inside their parent. */
async function addSubmodules(state: ScanState): Promise<void> {
  for (const repo of state.repos) {
    for (const subPath of await submodulePaths(repo.root)) {
      if (scanStopped(state)) return;
      state.visited += 1;
      const depth = subPath.split("/").filter((part) => part.length > 0).length;
      if (depth > REPO_SCAN.maxDepth) continue;
      const subRoot = path.join(repo.root, subPath);
      const relFromFolder = path.relative(state.resolved, subRoot).split(path.sep).join("/") || ".";
      const present = await hasGitEntry(subRoot);
      if (present) await addRepo(state, subRoot, relFromFolder, { submodule: true });
    }
  }
}

/**
 * Discovers the repositories in or around `directory`:
 * - the repository containing `directory` (as plain git resolves upward; the folder may be a subfolder of it);
 * - repositories nested inside `directory` up to REPO_SCAN.maxDepth, skipping hidden folders and
 *   node_modules, not descending into a found repository's ignored folders, capped at REPO_SCAN.maxRepos
 *   nested repositories and REPO_SCAN.maxVisited directories visited;
 * - its submodules, marked `submodule`;
 * - the session folder at `~`, an ancestor of home or `/` is refused: no scan; a work tree whose top
 *   level is home or `/` (a dotfiles repository) is not listed as the containing repository.
 * Cached per folder for REPO_SCAN.discoveryCacheMs; each repository's status is re-read at most
 * every REPO_SCAN.statusCacheMs while the cached list is served.
 */
export async function discoverRepos(directory: string, refresh = false): Promise<GitReposPayload> {
  if (!directory || !path.isAbsolute(directory))
    return { repos: [], truncated: false, error: "Not a folder." };
  let resolved: string;
  try {
    resolved = await realpath(directory);
    if (!(await Bun.file(resolved).stat()).isDirectory())
      return { repos: [], truncated: false, error: "Not a folder." };
  } catch {
    return { repos: [], truncated: false, error: "Folder not found." };
  }
  if (await isRefusedRoot(resolved)) {
    return { repos: [], truncated: false, error: "Refusing to scan the home or system folder." };
  }
  const key = await cacheKey(resolved);
  const now = Date.now();
  const cached = discoveryCache.get(key);
  if (!refresh && cached && now - cached.at < REPO_SCAN.discoveryCacheMs) {
    await rereadStale(cached.repos);
    const repos = cached.repos.map((repo) => {
      const latest = statusCache.get(repo.root)?.repo;
      if (!latest) return repo;
      const { branch, detached, changed } = latest;
      return Object.assign({ ...repo }, { branch, detached, changed });
    });
    return { repos, truncated: cached.truncated, error: null };
  }

  const state: ScanState = {
    resolved,
    started: now,
    repos: [],
    truncated: false,
    seen: new Set(),
    visited: 0,
  };
  await addContainingRepo(state);
  if (!scanStopped(state)) await addNestedRepos(state);
  if (!scanStopped(state)) await addSubmodules(state);
  if (state.repos.length >= REPO_SCAN.maxRepos) state.truncated = true;
  discoveryCache.set(key, { at: now, repos: state.repos, truncated: state.truncated });
  for (const repo of state.repos) statusCache.set(repo.root, { at: now, repo });
  return { repos: state.repos, truncated: state.truncated, error: null };
}
