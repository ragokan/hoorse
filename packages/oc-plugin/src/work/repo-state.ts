// Repository state for `work.state`: a work tree (or a folder inside one) read from git porcelain,
// or a folder that holds checkouts found by repo-scan. Pure parsers are exported for tests.
import { realpath } from "node:fs/promises";
import { basename, relative, resolve, sep } from "node:path";
import { workCache } from "./cache";
import { githubRemote, runGit } from "./git";
import { isGuardedFolder, scanCheckouts } from "./repo-scan";
import { REPO_SCAN, type CheckoutState } from "./shared";

export interface ParsedStatus {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: number;
}

/** Read `git status --porcelain=v2 --branch --untracked-files=all`. */
export function parsePorcelainV2(stdout: string): ParsedStatus {
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  let files = 0;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("# ")) {
      const rest = line.slice(2);
      const space = rest.indexOf(" ");
      const key = space < 0 ? rest : rest.slice(0, space);
      const value = space < 0 ? "" : rest.slice(space + 1);
      if (key === "branch.head") branch = value === "(detached)" ? null : value;
      else if (key === "branch.upstream") upstream = value;
      else if (key === "branch.ab") {
        const match = /^\+(\d+) -(\d+)$/.exec(value);
        if (match) {
          ahead = Number(match[1]);
          behind = Number(match[2]);
        }
      }
      continue;
    }
    const kind = line[0];
    if (kind === "1" || kind === "2" || kind === "u" || kind === "?") files++;
  }
  return { branch, upstream, ahead, behind, files };
}

/** Sum added/removed lines from `git diff --numstat HEAD`; binary files count as zero lines. */
export function parseNumstat(stdout: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const a = Number.parseInt(parts[0] ?? "", 10);
    const r = Number.parseInt(parts[1] ?? "", 10);
    if (Number.isFinite(a)) added += a;
    if (Number.isFinite(r)) removed += r;
  }
  return { added, removed };
}

export interface LastCommit {
  sha: string;
  subject: string;
  at: number;
}

/** Parse `git log -1 --format=%h%x00%s%x00%ct`. */
export function parseLastCommit(stdout: string): LastCommit | undefined {
  const trimmed = stdout.replace(/\r?\n$/, "");
  if (!trimmed) return undefined;
  const [sha, subject, seconds] = trimmed.split("\0");
  if (!sha || subject === undefined || seconds === undefined) return undefined;
  const at = Number(seconds) * 1000;
  if (!Number.isFinite(at)) return undefined;
  return { sha, subject, at };
}

/** The git half of a checkout: everything cached for `REPO_SCAN.statusCacheMs`. */
export interface GitSnapshot {
  path: string;
  name: string;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: number;
  added: number;
  removed: number;
  last?: LastCommit;
  remote?: string;
}

const GIT_MISSING = /isn't installed/i;

export interface TreeLocation {
  root: string | null;
  gitMissing: boolean;
}

/** Resolve the work tree root containing `folder`; `gitMissing` when git itself is absent. */
export async function workTreeRoot(folder: string, signal?: AbortSignal): Promise<TreeLocation> {
  const result = await runGit(["rev-parse", "--show-toplevel"], { cwd: folder, signal });
  if (result.ok) {
    const root = result.stdout.trim();
    if (!root) return { root: null, gitMissing: false };
    // A dotfiles repository rooted at the home directory (or at `/`) is not a checkout anyone wants
    // reported: the folder counts as outside any work tree, so checkouts under it can still show.
    if (await isGuardedFolder(root)) return { root: null, gitMissing: false };
    return { root: resolve(root), gitMissing: false };
  }
  return { root: null, gitMissing: GIT_MISSING.test(result.message) };
}

async function readSnapshot(root: string, signal?: AbortSignal): Promise<GitSnapshot | null> {
  const status = await runGit(["status", "--porcelain=v2", "--branch", "--untracked-files=all"], {
    cwd: root,
    signal,
  });
  if (!status.ok) return null;
  const parsed = parsePorcelainV2(status.stdout);
  const [numstat, log, remote] = await Promise.all([
    runGit(["diff", "--numstat", "HEAD"], { cwd: root, signal }),
    runGit(["log", "-1", "--format=%h%x00%s%x00%ct"], { cwd: root, signal }),
    githubRemote(root, signal),
  ]);
  const counts = numstat.ok ? parseNumstat(numstat.stdout) : { added: 0, removed: 0 };
  const last = log.ok ? parseLastCommit(log.stdout) : undefined;
  const snapshot: GitSnapshot = {
    path: root,
    name: basename(root),
    branch: parsed.branch,
    upstream: parsed.upstream,
    ahead: parsed.ahead,
    behind: parsed.behind,
    files: parsed.files,
    added: counts.added,
    removed: counts.removed,
  };
  if (last) snapshot.last = last;
  if (remote) snapshot.remote = remote;
  return snapshot;
}

/** Run `run` over items with a bounded number in flight. */
async function mapPool<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]!);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

const POOL = 8;

/**
 * The git snapshots of `roots`, through the shared 15 s cache. A root that cannot be read keeps
 * its last snapshot when there is one and is otherwise absent from the map. A failure is per root.
 */
export async function readSnapshots(
  roots: readonly string[],
  signal?: AbortSignal,
): Promise<Map<string, GitSnapshot>> {
  const result = new Map<string, GitSnapshot>();
  if (roots.length === 0) return result;
  const cache = workCache();
  const keys = roots.map((root) => `git:${root}`);
  const read = await cache.read<GitSnapshot>(
    keys,
    async (missing) => {
      const loaded = await mapPool(missing, POOL, async (key) => {
        const root = key.slice("git:".length);
        try {
          return await readSnapshot(root, signal);
        } catch (error) {
          if (signal?.aborted) throw error;
          return null;
        }
      });
      const values = new Map<string, GitSnapshot>();
      missing.forEach((key, index) => {
        const snapshot = loaded[index];
        if (snapshot) values.set(key, snapshot);
      });
      return values;
    },
    REPO_SCAN.statusCacheMs,
  );
  for (const key of keys) {
    const cached = read.get(key);
    if (cached) result.set(cached.value.path, cached.value);
  }
  return result;
}

export function checkoutFrom(snapshot: GitSnapshot, rel: string): CheckoutState {
  const checkout: CheckoutState = {
    path: snapshot.path,
    name: snapshot.name,
    rel,
    branch: snapshot.branch,
    upstream: snapshot.upstream,
    ahead: snapshot.ahead,
    behind: snapshot.behind,
    files: snapshot.files,
    added: snapshot.added,
    removed: snapshot.removed,
  };
  if (snapshot.last) checkout.last = snapshot.last;
  if (snapshot.remote) checkout.remote = snapshot.remote;
  return checkout;
}

async function relTo(folder: string, target: string): Promise<string> {
  let real = resolve(folder);
  try {
    real = await realpath(real);
  } catch {
    // A missing folder keeps its lexical path.
  }
  const rel = relative(real, target).split(sep).join("/");
  return rel === "" ? "." : rel;
}

/** The git-only result of reading the session's folder. No gh process runs for this. */
export type RepoGit =
  | { kind: "none" }
  | { kind: "tree"; checkout: CheckoutState; branch: string | null; remote: string | undefined }
  | {
      kind: "checkouts";
      root: string;
      shown: CheckoutState[];
      others: { path: string; name: string; rel: string; branch: string | null }[];
    };

export interface RepoGitInput {
  folder: string;
  /** Lowercased `owner/repo` of every linked ref: checkouts whose remote matches stay visible. */
  linkedRepos: readonly string[];
  signal?: AbortSignal;
}

/** Read the git state of the session's folder: a work tree, a folder of checkouts, or neither. */
export async function readRepoGit(input: RepoGitInput): Promise<RepoGit> {
  const { folder, signal } = input;
  if (!folder) return { kind: "none" };
  // The home directory, its ancestors and `/` are never reported or scanned.
  if (await isGuardedFolder(folder)) return { kind: "none" };
  const tree = await workTreeRoot(folder, signal);
  if (tree.gitMissing) return { kind: "none" };
  if (tree.root) {
    const snapshots = await readSnapshots([tree.root], signal);
    const snapshot = snapshots.get(tree.root);
    if (!snapshot) return { kind: "none" };
    const checkout = checkoutFrom(snapshot, await relTo(folder, snapshot.path));
    return { kind: "tree", checkout, branch: snapshot.branch, remote: snapshot.remote };
  }
  // The home directory, its ancestors and `/` are never scanned for checkouts.
  if (await isGuardedFolder(folder)) return { kind: "none" };
  const scanned = await scanCheckouts(folder, { signal });
  if (scanned.length === 0) return { kind: "none" };
  const snapshots = await readSnapshots(
    scanned.map((entry) => entry.path),
    signal,
  );
  const linked = new Set(input.linkedRepos.map((repo) => repo.toLowerCase()));
  const shown: CheckoutState[] = [];
  const others: { path: string; name: string; rel: string; branch: string | null }[] = [];
  for (const entry of scanned) {
    const snapshot = snapshots.get(entry.path);
    if (!snapshot) continue;
    const checkout = checkoutFrom(snapshot, entry.rel);
    const matches = snapshot.remote !== undefined && linked.has(snapshot.remote.toLowerCase());
    if (matches || checkout.files > 0 || checkout.ahead > 0) shown.push(checkout);
    else
      others.push({
        path: checkout.path,
        name: checkout.name,
        rel: checkout.rel,
        branch: checkout.branch,
      });
  }
  if (shown.length === 0 && others.length === 0) return { kind: "none" };
  shown.sort(
    (a, b) => b.files - a.files || compareText(a.name, b.name) || compareText(a.rel, b.rel),
  );
  others.sort((a, b) => compareText(a.rel, b.rel) || compareText(a.name, b.name));
  return { kind: "checkouts", root: basename(resolve(folder)), shown, others };
}
