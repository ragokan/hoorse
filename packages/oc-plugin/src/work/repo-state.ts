// Repository state for `work.state`: a work tree (or a folder inside one) read from git porcelain,
// or a folder that holds checkouts found by repo-scan. Pure parsers are exported for tests.
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { branchTotalOf, readBranchNumstat } from "./branch-total";
import { workCache } from "./cache";
import { githubRemote, runGit } from "./git";
import { canonicalPath, isGuardedFolder, scanCheckouts, type ScannedCheckout } from "./repo-scan";
import {
  commonDirOf,
  groupWorktrees,
  mainName,
  readLinkedWorktrees,
  readMainWorktree,
  type RawWorktree,
} from "./repo-worktrees";
import {
  REPO_SCAN,
  WORKTREE_LIST_MAX,
  type CheckoutState,
  type LineTotal,
  type LinkedWorktree,
  type OtherCheckout,
} from "./shared";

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

/** The paths of `git status --porcelain=v2`'s untracked entries; a quoted (unusual) name is skipped. */
export function parseUntracked(stdout: string): string[] {
  const paths: string[] = [];
  for (const line of stdout.split(/\r?\n/))
    if (line.startsWith("? ") && !line.startsWith('? "')) paths.push(line.slice(2));
  return paths;
}

/** Untracked files whose lines are counted; the rest add nothing, so a larger set reads as a lower bound. */
const UNTRACKED_FILES_MAX = 2000;
/** A larger file counts no lines, as in the Git tab. */
const UNTRACKED_FILE_BYTES = 1024 * 1024;
/** Bytes read for one count; files past it add nothing. */
const UNTRACKED_TOTAL_BYTES = 32 * 1024 * 1024;
const UNTRACKED_POOL = 16;

/** The lines of one file's bytes, as the Git tab counts an untracked file: a binary file (a NUL) has none. */
export function countLines(bytes: Uint8Array): number {
  if (bytes.length === 0 || bytes.includes(0)) return 0;
  let lines = 0;
  for (let at = bytes.indexOf(10); at !== -1; at = bytes.indexOf(10, at + 1)) lines++;
  return bytes[bytes.length - 1] === 10 ? lines : lines + 1;
}

/**
 * The added lines of untracked files, which `git diff` does not list. Read here, not by git: one
 * git spawn per file would cost more than the whole status. Bounded by file count, size and bytes.
 */
export async function countUntrackedLines(
  root: string,
  paths: readonly string[],
  signal?: AbortSignal,
): Promise<number> {
  let budget = UNTRACKED_TOTAL_BYTES;
  const counts = await mapPool(
    paths.slice(0, UNTRACKED_FILES_MAX),
    UNTRACKED_POOL,
    async (path) => {
      if (signal?.aborted) return 0;
      try {
        const file = join(root, path);
        const info = await stat(file);
        if (!info.isFile() || info.size > UNTRACKED_FILE_BYTES || info.size > budget) return 0;
        budget -= info.size;
        return countLines(await readFile(file));
      } catch {
        return 0;
      }
    },
  );
  return counts.reduce((sum, count) => sum + count, 0);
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
  total?: LineTotal;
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
  // quotepath=off: a non-ASCII file name arrives as itself, so untracked files can be read.
  const status = await runGit(
    ["-c", "core.quotepath=off", "status", "--porcelain=v2", "--branch", "--untracked-files=all"],
    { cwd: root, signal },
  );
  if (!status.ok) return null;
  const parsed = parsePorcelainV2(status.stdout);
  const [numstat, untracked, remote, branchNumstat] = await Promise.all([
    runGit(["diff", "--numstat", "HEAD"], { cwd: root, signal }),
    countUntrackedLines(root, parseUntracked(status.stdout), signal),
    githubRemote(root, signal),
    readBranchNumstat(root, signal),
  ]);
  const counts = numstat.ok ? parseNumstat(numstat.stdout) : { added: 0, removed: 0 };
  const snapshot: GitSnapshot = {
    path: root,
    name: basename(root),
    branch: parsed.branch,
    upstream: parsed.upstream,
    ahead: parsed.ahead,
    behind: parsed.behind,
    files: parsed.files,
    added: counts.added + untracked,
    removed: counts.removed,
  };
  if (remote) snapshot.remote = remote;
  const total =
    branchNumstat === undefined
      ? undefined
      : branchTotalOf(parseNumstat(branchNumstat), untracked, snapshot);
  if (total) snapshot.total = total;
  return snapshot;
}

/** Run `run` over items with a bounded number in flight. */
export async function mapPool<T, R>(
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
  if (snapshot.total) checkout.total = snapshot.total;
  if (snapshot.remote) checkout.remote = snapshot.remote;
  return checkout;
}

/** Worktrees whose status is read per scan; the rest are listed, from their administrative files only, without marks. */
const MAX_WORKTREE_STATUS = 48;

/**
 * How long another worktree's status is served before git runs again. Its counts may lag this long
 * (the tree being read keeps the 15 s cache), but a change to its HEAD or index ends it at once.
 */
const WORKTREE_STATUS_CACHE_MS = 60_000;

/** A worktree's status and the HEAD and index it was read for. */
interface WorktreeRead {
  state: LinkedWorktree;
  stamp: string;
}

/** What a worktree's HEAD and index look like: a commit, checkout, merge or stage changes it. */
async function stampOf(worktree: RawWorktree): Promise<string> {
  const index = await stat(join(worktree.gitDir, "index")).catch(() => null);
  return `${worktree.touched}:${index?.mtimeMs ?? 0}:${index?.size ?? 0}`;
}

/** One `git status` (no diff, log or remote) per worktree, cached for 60 s unless its HEAD or index changes. */
async function readWorktreeStates(
  worktrees: readonly RawWorktree[],
  signal?: AbortSignal,
): Promise<Map<string, LinkedWorktree>> {
  const result = new Map<string, LinkedWorktree>();
  if (worktrees.length === 0) return result;
  const cache = workCache();
  // Stamped before git runs, so a change made while it reads is seen by the next read. The NUL ends
  // the key, so forgetting one worktree's entry by prefix leaves `main-dirty` alone when `main` changed.
  const stamps = new Map<string, string>(
    await Promise.all(
      worktrees.map(
        async (worktree) => [`wt:${worktree.path}\0`, await stampOf(worktree)] as const,
      ),
    ),
  );
  const keys = [...stamps.keys()];
  for (const key of keys) {
    const kept = cache.peek<WorktreeRead>([key]).get(key);
    if (kept !== undefined && kept.value.stamp !== stamps.get(key)) cache.forget(key);
  }
  const read = await cache.read<WorktreeRead>(
    keys,
    async (missing) => {
      const loaded = await mapPool(missing, POOL, async (key) => {
        const path = key.slice("wt:".length, -1);
        try {
          const status = await runGit(["status", "--porcelain=v2", "--branch"], {
            cwd: path,
            signal,
          });
          if (!status.ok) return null;
          const parsed = parsePorcelainV2(status.stdout);
          return {
            state: {
              path,
              name: basename(path),
              branch: parsed.branch,
              ahead: parsed.ahead,
              files: parsed.files,
            },
            stamp: stamps.get(key) ?? "",
          } satisfies WorktreeRead;
        } catch (error) {
          if (signal?.aborted) throw error;
          return null;
        }
      });
      const values = new Map<string, WorktreeRead>();
      missing.forEach((key, index) => {
        const fresh = loaded[index];
        if (fresh) values.set(key, fresh);
      });
      return values;
    },
    WORKTREE_STATUS_CACHE_MS,
  );
  for (const key of keys) {
    const cached = read.get(key);
    if (cached) result.set(cached.value.state.path, cached.value.state);
  }
  return result;
}

function byRecent(a: RawWorktree, b: RawWorktree): number {
  return b.touched - a.touched || compareText(a.path, b.path);
}

function hasWork(worktree: Pick<LinkedWorktree, "ahead" | "files">): boolean {
  return worktree.files > 0 || worktree.ahead > 0;
}

/** Which worktrees get a status read: the most recent of each repository, 48 in all. */
function pickForStatus(sets: readonly (readonly RawWorktree[])[]): RawWorktree[] {
  const picked: RawWorktree[] = [];
  for (const set of sets)
    for (const worktree of set) if (picked.length < MAX_WORKTREE_STATUS) picked.push(worktree);
  return picked;
}

/** A repository's worktree fields: the count and a bounded list, those with work first, then the most recently used. */
function worktreeFields(
  raw: readonly RawWorktree[],
  states: ReadonlyMap<string, LinkedWorktree>,
): Pick<CheckoutState, "worktrees" | "worktreeList"> {
  if (raw.length === 0) return {};
  const listed = raw.map((worktree): LinkedWorktree => {
    const state = states.get(worktree.path);
    return {
      path: worktree.path,
      name: basename(worktree.path),
      branch: state ? state.branch : worktree.branch,
      ahead: state?.ahead ?? 0,
      files: state?.files ?? 0,
    };
  });
  // `toSorted` is stable: the recency order of `raw` breaks ties.
  listed.sort((a, b) => b.files - a.files || b.ahead - a.ahead);
  const worked = listed.filter(hasWork);
  const rest = listed.filter((worktree) => !hasWork(worktree));
  return { worktrees: raw.length, worktreeList: [...worked, ...rest].slice(0, WORKTREE_LIST_MAX) };
}

interface Folded {
  /** The real checkouts, plus the main repositories that only linked worktrees led us to. */
  checkouts: ScannedCheckout[];
  /** The checkouts that are main repositories outside the scanned folder, and how many of their worktrees the scan saw. */
  outside: Map<string, number>;
  /** Bare main repositories (no working tree to read): one plain row each. */
  bare: { row: OtherCheckout; commonDir: string }[];
}

/** Fold the scan's linked worktrees into their main repositories; the 64 cap holds for the result. */
async function foldWorktrees(folder: string, scanned: readonly ScannedCheckout[]): Promise<Folded> {
  if (!scanned.some((entry) => entry.linkedTo))
    return { checkouts: [...scanned], outside: new Map(), bare: [] };
  const canon = new Map<string, string>();
  await Promise.all(
    scanned
      .filter((entry) => !entry.linkedTo)
      .map(async (entry) => void canon.set(entry.path, await canonicalPath(entry.path))),
  );
  const groups = groupWorktrees(scanned, (path) => canon.get(path) ?? path);
  const checkouts = scanned.filter((entry) => !entry.linkedTo);
  const bare: Folded["bare"] = [];
  const outside = new Map<string, number>();
  for (const [root, group] of groups.outside) {
    const rel = await relTo(folder, root);
    if (group.main.bare) {
      bare.push({
        commonDir: root,
        row: {
          path: root,
          name: mainName(group.main),
          rel,
          branch: null,
          worktrees: group.worktrees.length,
        },
      });
      continue;
    }
    checkouts.push({ path: root, name: basename(root), rel });
    outside.set(root, group.worktrees.length);
  }
  checkouts.splice(REPO_SCAN.maxRepos);
  return {
    checkouts,
    outside,
    bare: bare.slice(0, Math.max(0, REPO_SCAN.maxRepos - checkouts.length)),
  };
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

/** The other worktrees of the repository `root` belongs to: its main working tree (when `root` is a linked one) and the linked ones. */
async function otherWorktrees(
  root: string,
  signal?: AbortSignal,
): Promise<Pick<CheckoutState, "worktrees" | "worktreeList">> {
  const commonDir = await commonDirOf(root);
  if (!commonDir) return {};
  const [linked, main, real] = await Promise.all([
    readLinkedWorktrees(commonDir),
    readMainWorktree(commonDir),
    canonicalPath(root),
  ]);
  const raw = [...linked, ...(main ? [main] : [])]
    .filter((worktree) => worktree.path !== root && worktree.path !== real)
    .toSorted(byRecent);
  const states = await readWorktreeStates(pickForStatus([raw]), signal);
  return worktreeFields(raw, states);
}

/** The git-only result of reading the session's folder. No gh process runs for this. */
export type RepoGit =
  | { kind: "none" }
  | { kind: "tree"; checkout: CheckoutState; branch: string | null; remote: string | undefined }
  | {
      kind: "checkouts";
      root: string;
      shown: CheckoutState[];
      others: OtherCheckout[];
    };

export interface RepoGitInput {
  folder: string;
  /** Lowercased `owner/repo` of every linked ref: checkouts whose remote matches stay visible. */
  linkedRepos: readonly string[];
  signal?: AbortSignal;
}

/** Worktrees of the checkouts nested in a work tree that get a full row: the first 8 with work. */
const MAX_FULL_WORKTREES = 8;

/** Give those worktrees the rest of a row (behind, uncommitted lines) through the same snapshot a checkout is read with. */
async function fillWorktrees(
  checkouts: readonly CheckoutState[],
  signal?: AbortSignal,
): Promise<void> {
  const picked = checkouts
    .flatMap((checkout) => checkout.worktreeList?.filter(hasWork) ?? [])
    .slice(0, MAX_FULL_WORKTREES);
  if (picked.length === 0) return;
  const snapshots = await readSnapshots(
    picked.map((worktree) => worktree.path),
    signal,
  );
  for (const worktree of picked) {
    const snapshot = snapshots.get(worktree.path);
    if (!snapshot) continue;
    worktree.behind = snapshot.behind;
    worktree.added = snapshot.added;
    worktree.removed = snapshot.removed;
    if (snapshot.total) worktree.total = snapshot.total;
  }
}

interface CheckoutsInput {
  folder: string;
  scanned: readonly ScannedCheckout[];
  linkedRepos: readonly string[];
  signal?: AbortSignal;
  /** The session's own work tree, listed first and always shown, when the folder is inside one. */
  own?: CheckoutState;
}

/** Read the scanned checkouts of `folder`: the busy and linked ones as full rows, the rest behind "N more". */
async function readCheckouts(input: CheckoutsInput): Promise<RepoGit> {
  const { folder, signal, own } = input;
  const entries: ScannedCheckout[] = own
    ? [{ path: own.path, name: own.name, rel: own.rel }, ...input.scanned]
    : [...input.scanned];
  const folded = await foldWorktrees(folder, entries);
  const isOwn = (entry: ScannedCheckout) => own !== undefined && entry.path === own.path;
  const [raws, bareRaws] = await Promise.all([
    Promise.all(
      folded.checkouts.map(async (entry) =>
        isOwn(entry)
          ? []
          : (await readLinkedWorktrees(join(entry.path, ".git"))).toSorted(byRecent),
      ),
    ),
    Promise.all(
      folded.bare.map(async (entry) => (await readLinkedWorktrees(entry.commonDir)).length),
    ),
  ]);
  const [snapshots, states] = await Promise.all([
    readSnapshots(
      folded.checkouts.filter((entry) => !isOwn(entry)).map((entry) => entry.path),
      signal,
    ),
    readWorktreeStates(pickForStatus(raws), signal),
  ]);
  const linked = new Set(input.linkedRepos.map((repo) => repo.toLowerCase()));
  const shown: CheckoutState[] = [];
  const others: OtherCheckout[] = folded.bare.map((entry, index) => ({
    ...entry.row,
    worktrees: bareRaws[index] || entry.row.worktrees,
  }));
  folded.checkouts.forEach((entry, index) => {
    if (isOwn(entry)) return;
    const snapshot = snapshots.get(entry.path);
    const raw = raws[index] ?? [];
    if (!snapshot) {
      // A main repository only a linked worktree led us to, and that cannot be read: one plain row.
      const seen = folded.outside.get(entry.path);
      if (seen !== undefined)
        others.push({
          path: entry.path,
          name: entry.name,
          rel: entry.rel,
          branch: null,
          worktrees: raw.length || seen,
        });
      return;
    }
    const checkout = checkoutFrom(snapshot, entry.rel);
    Object.assign(checkout, worktreeFields(raw, states));
    const matches = snapshot.remote !== undefined && linked.has(snapshot.remote.toLowerCase());
    const worked = checkout.worktreeList?.some(hasWork) === true;
    if (matches || checkout.files > 0 || checkout.ahead > 0 || worked) shown.push(checkout);
    else {
      const other: OtherCheckout = {
        path: checkout.path,
        name: checkout.name,
        rel: checkout.rel,
        branch: checkout.branch,
      };
      if (checkout.worktrees !== undefined) other.worktrees = checkout.worktrees;
      others.push(other);
    }
  });
  if (shown.length === 0 && others.length === 0 && !own) return { kind: "none" };
  shown.sort(
    (a, b) => b.files - a.files || compareText(a.name, b.name) || compareText(a.rel, b.rel),
  );
  others.sort((a, b) => compareText(a.rel, b.rel) || compareText(a.name, b.name));
  if (own) await fillWorktrees(shown, signal);
  // The tree's own repository follows the checkouts nested in it, whether or not it has a GitHub remote:
  // a wrapper folder (notes and tasks around the real projects) is often a repository too, and the work is in the nested ones.
  const ordered = own ? [...shown, own] : shown;
  return { kind: "checkouts", root: basename(resolve(folder)), shown: ordered, others };
}

/** Read the git state of the session's folder: a work tree (with the checkouts nested in it), a folder of checkouts, or neither. */
export async function readRepoGit(input: RepoGitInput): Promise<RepoGit> {
  const { folder, signal } = input;
  if (!folder) return { kind: "none" };
  // The home directory, its ancestors and `/` are never reported or scanned.
  if (await isGuardedFolder(folder)) return { kind: "none" };
  const tree = await workTreeRoot(folder, signal);
  if (tree.gitMissing) return { kind: "none" };
  if (tree.root) {
    // The three reads are independent: the tree's own status, the status of its other worktrees
    // (up to 48 `git status` runs) and the scan for nested checkouts.
    const [snapshots, worktrees, scanned] = await Promise.all([
      readSnapshots([tree.root], signal),
      otherWorktrees(tree.root, signal),
      scanCheckouts(folder, { signal }),
    ]);
    const snapshot = snapshots.get(tree.root);
    if (!snapshot) return { kind: "none" };
    const checkout = checkoutFrom(snapshot, await relTo(folder, snapshot.path));
    Object.assign(checkout, worktrees);
    // Checkouts nested inside the work tree (a clone, or a worktree of another repository) show
    // under it. The tree's own linked worktrees are its worktree rows, not nested checkouts.
    const own = await canonicalPath(tree.root);
    const nested = scanned.filter((entry) => entry.linkedTo?.root !== own);
    if (nested.length === 0)
      return { kind: "tree", checkout, branch: snapshot.branch, remote: snapshot.remote };
    return readCheckouts({
      folder,
      scanned: nested,
      linkedRepos: input.linkedRepos,
      signal,
      own: checkout,
    });
  }
  const scanned = await scanCheckouts(folder, { signal });
  if (scanned.length === 0) return { kind: "none" };
  return readCheckouts({ folder, scanned, linkedRepos: input.linkedRepos, signal });
}
