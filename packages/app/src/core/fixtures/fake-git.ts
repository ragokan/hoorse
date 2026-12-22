// The fixture host's git: OpenCode's native VCS routes in the daemon's current shape
// (`{ location, data }`, @opencode/client 2.4.2 VcsGetOutput / VcsDiffOutput) with what the app
// reads (`vcs.get`, `vcs.status`, `vcs.diff`), plus the daemon's `git.*` RPCs over the same
// synthetic repository state. Every repository and patch is synthetic.
// Each folder is a repository on `main` unless a test changes it (`repo`, `update`).

import type {
  GitBranch,
  GitBranchCheckoutPayload,
  GitBranchesPayload,
  GitCommit,
  GitCommitDiffPayload,
  GitCommitPayload,
  GitCommitsPayload,
  GitDiffPayload,
  GitFileChangeKind,
  GitFileDiff,
  GitFileStatus,
  GitMutationPayload,
  GitRepo,
  GitReposPayload,
  GitStashPayload,
  GitWorktreeUnreachablePayload,
  GitStatusPayload,
  GitSyncPayload,
} from "@hoorse/protocol/git";
import { SWITCH_STASH_PREFIX } from "@hoorse/protocol/git";

/** A changed file as native VCS reports it. */
export interface FakeVcsFile {
  file: string;
  additions: number;
  deletions: number;
  status: "added" | "deleted" | "modified";
  patch: string;
  /** Binary files have no text diff (the pane shows the Binary file state). */
  binary?: boolean;
  /** Over the daemon's per-file diff cap (the pane shows the Diff too large state). */
  tooLarge?: boolean;
}

export interface FakeCommit {
  sha: string;
  shortSha: string;
  subject: string;
  authorName: string;
  authorDate: string;
  isOnRemote: boolean;
  files: FakeVcsFile[];
}

export interface FakeRepo {
  /** "git", or undefined for a folder outside a repository. */
  provider?: string;
  branch: { current?: string; default?: string };
  /** Uncommitted changes (the working diff). */
  working: FakeVcsFile[];
  /** Files staged in the index (still in `working` until committed). */
  staged?: string[];
  /** Committed since the base (the committed diff; branch = committed + working). */
  committed: FakeVcsFile[];
  /** Branches other than the current one. */
  branches?: string[];
  /** Upstream name (null when unpublished). */
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  /** Commit history (ahead of base), newest first. */
  commits?: FakeCommit[];
  /** Paths among `working` that a merge left conflicted. */
  conflicted?: string[];
  /** Staged paths edited again since (listed under Staged and under Changes). */
  editedSinceStaged?: string[];
  /** No commit yet. */
  unborn?: boolean;
  /** Untracked paths among `working` (default: added files). */
  untracked?: string[];
  /** Discard calls, for assertions. */
  discards?: { paths: string[]; untracked: boolean; staged: boolean }[];
  /** commit messages passed to `git.commit`. */
  commitMessages?: string[];
  /** stashes pushed (messages). */
  stashes?: string[];
  /** The branch each of `stashes` was made on. */
  stashedOn?: string[];
  /** sync actions called. */
  syncs?: string[];
  /** `/api/vcs/diff` refuses as too large (the daemon's `too_large`). */
  tooLarge?: boolean;
  /** `/api/vcs/diff` answers 503 with this message, as OpenCode does when its VCS provider fails ("No merge base…"). */
  diffRefusal?: string;
}

/** A refusal with the daemon's JSON body. */
export class FakeGitError extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(typeof body.message === "string" ? body.message : `HTTP ${status}`);
  }
}

function countLines(patch: string) {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) additions++;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
  }
  return { additions, deletions };
}

export function fakeVcsFile(file: string, status: FakeVcsFile["status"], patch: string): FakeVcsFile {
  return { file, status, patch, ...countLines(patch) };
}

const BACKOFF_PATCH =
  "@@ -1,3 +1,4 @@\n export function backoff(attempt: number): number {\n-  return Math.min(30_000, 2 ** attempt * 100);\n+  const base = Math.min(30_000, 2 ** attempt * 100);\n+  return Math.round(Math.random() * base);\n }";
const JITTER_TEST_PATCH = [
  "@@ -0,0 +1,5 @@",
  '+import { expect, test } from "vitest";',
  '+import { backoff } from "../src/dispatch/backoff";',
  "+",
  '+test("backoff stays under the cap", () => expect(backoff(20)).toBeLessThanOrEqual(30_000));',
  "+",
].join("\n");

/** A folder's repository as the fixture starts it: `main` with two uncommitted files. */
export function defaultFakeRepo(): FakeRepo {
  return {
    provider: "git",
    branch: { current: "main", default: "main" },
    working: [
      fakeVcsFile("src/dispatch/backoff.ts", "modified", BACKOFF_PATCH),
      fakeVcsFile("test/jitter.test.ts", "added", JITTER_TEST_PATCH),
    ],
    committed: [],
  };
}

function kindOf(file: FakeVcsFile): GitFileChangeKind {
  return file.status;
}

function statusOfFile(file: FakeVcsFile, staged: boolean, untracked: boolean): GitFileStatus {
  return {
    path: file.file,
    index: staged ? (file.status === "added" ? "A" : file.status === "deleted" ? "D" : "M") : ".",
    worktree: untracked ? "?" : staged ? "." : file.status === "added" ? "A" : file.status === "deleted" ? "D" : "M",
    untracked,
    staged,
    additions: untracked ? file.additions : staged ? 0 : file.additions,
    deletions: untracked ? 0 : staged ? 0 : file.deletions,
    stagedAdditions: staged ? file.additions : 0,
    stagedDeletions: staged ? file.deletions : 0,
    ...(file.binary ? { binary: true } : {}),
  };
}

function diffOf(file: FakeVcsFile, staged: boolean): GitFileDiff {
  return {
    path: file.file,
    status: kindOf(file),
    patch: file.patch,
    additions: file.additions,
    deletions: file.deletions,
    tooLarge: file.tooLarge === true,
    ...(file.binary ? { binary: true } : {}),
  };
}

export class FakeGit {
  private readonly repoMap = new Map<string, FakeRepo>();
  /** Nested repositories below a parent folder (the session folder is not itself a repository). */
  private readonly nestedRepos = new Map<string, { root: string; rel: string; submodule: boolean; repo: FakeRepo }[]>();
  /** The next git.repos answer reports truncated (a cap was hit). */
  reposTruncated = false;
  /** Commits on no branch by worktree folder, as `git.worktree.unreachable` counts them; null: the read is refused. */
  readonly unreachable = new Map<string, number | null>();
  unreachableCommits(directory: string): GitWorktreeUnreachablePayload {
    const count = this.unreachable.has(directory) ? this.unreachable.get(directory)! : 0;
    if (count === null) return { error: "git rev-list failed" };
    return { error: null, count, ...(count ? { branch: "kept-3f2a9c1" } : {}) };
  }
  /** Expected refusals for the app's tests: "repos" | "status" | "diff" -> error message (the daemon's error field). */
  readonly failures = new Map<string, string>();
  /** Every git.diff read (tests assert the hide-whitespace refetch). */
  readonly diffCalls: { directory: string; path: string; staged: boolean; ignoreWhitespace: boolean }[] = [];
  /** Every git.repos read, with its refresh flag (tests assert the Refresh button). */
  readonly reposCalls: { directory: string; refresh: boolean }[] = [];
  /** Every repos / status / commits read the app made, with the reply's JSON size (the pill's read-cost tests). */
  readonly readLog: { rpc: "repos" | "status" | "commits"; directory: string; limit?: number; bytes: number }[] = [];

  /** Records a read the app made over the host transport and returns its reply. */
  logRead<T>(rpc: "repos" | "status" | "commits", directory: string, reply: T, limit?: number): T {
    this.readLog.push({ rpc, directory, ...(limit === undefined ? {} : { limit }), bytes: JSON.stringify(reply).length });
    return reply;
  }

  /**
   * `count` nested repositories repo-0 … repo-(count-1) under `parent` (a folder of checkouts like
   * ~/coding), `dirty` of them with one modified file and each with `ahead` commits ahead of main.
   */
  manyRepos(parent: string, count: number, options: { dirty?: number; ahead?: number } = {}): void {
    const dirty = options.dirty ?? 0;
    const ahead = options.ahead ?? 0;
    for (let index = 0; index < count; index += 1) {
      const repo = this.nestedRepo(parent, "repo-" + index);
      repo.branch = { current: "feature", default: "main" };
      repo.working = index < dirty ? [fakeVcsFile("f.txt", "modified", "@@ -1,1 +1,2 @@\n a\n+b")] : [];
      repo.commits = Array.from({ length: ahead }, (_, n) => ({
        sha: "c" + index + "x" + n,
        shortSha: "c" + index + "x" + n,
        subject: "Commit " + n,
        authorName: "Fixture Author",
        authorDate: "2026-12-15T10:00:00.000Z",
        isOnRemote: false,
        files: [fakeVcsFile("f" + n + ".txt", "modified", "@@ -1,1 +1,2 @@\n a\n+b")],
      }));
      repo.ahead = ahead;
    }
  }

  constructor(
    private readonly emit: (type: string, directory: string) => void,
    private readonly excluded: (directory: string) => boolean,
  ) {}

  /** The folder's repository (made on first use); mutate it, then `update` to tell subscribers. */
  repo(directory: string): FakeRepo {
    let repo = this.repoMap.get(directory);
    if (!repo) {
      repo = this.excluded(directory) ? { branch: {}, working: [], committed: [] } : defaultFakeRepo();
      this.repoMap.set(directory, repo);
    }
    return repo;
  }

  /**
   * A nested repository under `parent` (the session folder is not a repository): the parent stops
   * being a repo, and the nested root gets its own `FakeRepo`. Returns that repo so a test can
   * mutate it. `submodule` marks it as a submodule of an enclosing repo for the UI's badge.
   */
  nestedRepo(parent: string, rel: string, options: { submodule?: boolean; repo?: Partial<FakeRepo> } = {}): FakeRepo {
    const parentRepo = this.repo(parent);
    parentRepo.provider = undefined;
    const root = parent.replace(/\/+$/, "") + "/" + rel.replace(/^\/+/, "");
    const child = this.repo(root);
    if (options.repo) Object.assign(child, options.repo);
    const list = this.nestedRepos.get(parent) ?? [];
    const existing = list.find((entry) => entry.root === root);
    if (existing) existing.repo = child;
    else list.push({ root, rel, submodule: options.submodule === true, repo: child });
    this.nestedRepos.set(parent, list);
    return child;
  }

  /** Changes a repository and emits `filesystem.changed` at the folder. */
  update(directory: string, change: (repo: FakeRepo) => void) {
    change(this.repo(directory));
    this.emit("filesystem.changed", directory);
  }

  private isUntracked(repo: FakeRepo, file: string): boolean {
    // A staged file is tracked (its index entry exists), even when it was added since HEAD.
    if (this.isStaged(repo, file)) return false;
    if (repo.untracked) return repo.untracked.includes(file);
    return repo.working.some((entry) => entry.file === file && entry.status === "added");
  }

  private isStaged(repo: FakeRepo, file: string): boolean {
    return repo.staged?.includes(file) === true;
  }

  // ---- daemon git RPCs (fixture) ----

  /** Repositories in or containing `directory`: the folder's own repo (if any) and its bounded nested repos. */
  repos(directory: string, options?: { refresh?: boolean }): GitReposPayload {
    this.reposCalls.push({ directory, refresh: options?.refresh === true });
    const failure = this.failures.get("repos");
    if (failure !== undefined) return { repos: [], truncated: false, error: failure };
    const base = directory.replace(/\/+$/, "");
    const repos: GitRepo[] = [];
    const own = this.repoMap.get(base);
    if (own?.provider === "git") {
      const payload = this.status(base);
      repos.push({
        root: base,
        rel: ".",
        name: base.split("/").filter(Boolean).pop() ?? base,
        branch: payload.branch ?? null,
        detached: payload.detached ?? false,
        changed: payload.files?.length ?? 0,
        containing: true,
      });
    }
    for (const nested of this.nestedRepos.get(base) ?? []) {
      if (nested.repo.provider !== "git") continue;
      const payload = this.status(nested.root);
      repos.push({
        root: nested.root,
        rel: nested.rel,
        name: nested.root.split("/").filter(Boolean).pop() ?? nested.root,
        branch: payload.branch ?? null,
        detached: payload.detached ?? false,
        changed: payload.files?.length ?? 0,
        ...(nested.submodule ? { submodule: true } : {}),
      });
    }
    return { repos, truncated: this.reposTruncated, error: null };
  }

  status(directory: string): GitStatusPayload {
    const failure = this.failures.get("status");
    if (failure !== undefined) return { isRepo: true, error: failure };
    const repo = this.repo(directory);
    if (repo.provider !== "git") return { isRepo: false, error: "Not a Git repository." };
    const files = repo.working.map((file) => {
      const status = statusOfFile(file, this.isStaged(repo, file.file), this.isUntracked(repo, file.file));
      // As the daemon reports an unmerged file.
      if (repo.conflicted?.includes(file.file)) return { ...status, index: "U" as const, worktree: "U" as const, staged: true };
      if (status.staged && repo.editedSinceStaged?.includes(file.file)) {
        return { ...status, worktree: "M" as const, additions: file.additions, deletions: file.deletions };
      }
      return status;
    });
    return {
      isRepo: true,
      branch: repo.branch.current ?? null,
      detached: !repo.branch.current,
      unborn: repo.unborn === true,
      upstream: repo.upstream ?? null,
      ahead: repo.ahead ?? (repo.committed.length > 0 ? repo.committed.length : 0),
      behind: repo.behind ?? 0,
      operation: null,
      files,
      error: null,
    };
  }

  diff(input: { directory: string; path: string; originalPath?: string; staged: boolean; ignoreWhitespace?: boolean }): GitDiffPayload {
    this.diffCalls.push({ directory: input.directory, path: input.path, staged: input.staged, ignoreWhitespace: input.ignoreWhitespace === true });
    const failure = this.failures.get("diff");
    if (failure !== undefined) return { file: null, error: failure };
    const repo = this.repo(input.directory);
    if (repo.provider !== "git") return { file: null, error: "Not a Git repository." };
    const file = repo.working.find((entry) => entry.file === input.path);
    if (!file) return { file: null, error: null };
    if (input.staged && !this.isStaged(repo, file.file)) return { file: null, error: null };
    return { file: diffOf(file, input.staged), error: null };
  }

  branches(directory: string, options: { search?: string } = {}): GitBranchesPayload {
    const repo = this.repo(directory);
    if (repo.provider !== "git") return { current: null, branches: [], error: "Not a Git repository." };
    const current = repo.branch.current ?? null;
    const names = [current, ...(repo.branches ?? [])].filter((name): name is string => !!name);
    const needle = options.search?.trim().toLowerCase() ?? "";
    const branches: GitBranch[] = names
      .filter((name) => !needle || name.toLowerCase().includes(needle))
      .map((name) => ({
        name,
        current: name === current,
        upstream: name === current ? repo.upstream ?? null : null,
        ...(name === current ? { ahead: repo.ahead ?? 0, behind: repo.behind ?? 0 } : {}),
      }));
    return { current, branches, error: null };
  }

  commits(directory: string): GitCommitsPayload {
    const repo = this.repo(directory);
    if (repo.provider !== "git") return { baseRef: null, commits: [], error: "Not a Git repository." };
    const commits: GitCommit[] = (repo.commits ?? []).map((commit) => ({
      sha: commit.sha,
      shortSha: commit.shortSha,
      subject: commit.subject,
      authorName: commit.authorName,
      authorDate: commit.authorDate,
      isOnRemote: commit.isOnRemote,
      files: commit.files.map((file) => ({ ...diffOf(file, false), patch: "", tooLarge: false })),
    }));
    const total = { additions: 0, deletions: 0 };
    for (const commit of repo.commits ?? []) {
      for (const file of commit.files) {
        total.additions += file.additions;
        total.deletions += file.deletions;
      }
    }
    return { baseRef: repo.branch.default ?? "main", commits, total, error: null };
  }

  commitDiff(directory: string, sha: string): GitCommitDiffPayload {
    const repo = this.repo(directory);
    if (repo.provider !== "git") return { files: [], truncated: false, error: "Not a Git repository." };
    const commit = (repo.commits ?? []).find((entry) => entry.sha === sha);
    if (!commit) return { files: [], truncated: false, error: "Commit not found." };
    return { files: commit.files.map((file) => diffOf(file, false)), truncated: false, error: null };
  }

  stage(directory: string, input: { paths?: string[]; all?: boolean }): GitMutationPayload {
    const repo = this.repo(directory);
    if (repo.provider !== "git") return { error: "Not a Git repository." };
    const failure = this.failures.get("stage");
    if (failure !== undefined) return { error: failure };
    const paths = input.all ? repo.working.map((file) => file.file) : (input.paths ?? []);
    if (paths.length === 0) return { error: "No paths were given." };
    repo.staged = [...new Set([...(repo.staged ?? []), ...paths])];
    repo.conflicted = repo.conflicted?.filter((path) => !paths.includes(path));
    this.emit("filesystem.changed", directory);
    return { error: null };
  }

  unstage(directory: string, input: { paths?: string[]; all?: boolean }): GitMutationPayload {
    const repo = this.repo(directory);
    if (repo.provider !== "git") return { error: "Not a Git repository." };
    if (input.all) repo.staged = [];
    else {
      const drop = new Set(input.paths ?? []);
      repo.staged = (repo.staged ?? []).filter((path) => !drop.has(path));
    }
    this.emit("filesystem.changed", directory);
    return { error: null };
  }

  discard(directory: string, input: { paths: string[]; untracked?: boolean; staged?: boolean }): GitMutationPayload {
    const repo = this.repo(directory);
    if (repo.provider !== "git") return { error: "Not a Git repository." };
    if (!input.paths.length) return { error: "No paths were given." };
    const drop = new Set<string>();
    for (const path of input.paths) {
      const staged = this.isStaged(repo, path);
      // As the daemon: a file with no copy to go back to is removed only when the request says so.
      const isNew =
        this.isUntracked(repo, path) ||
        (input.staged === true && repo.working.some((file) => file.file === path && file.status === "added"));
      if (isNew && input.untracked !== true) {
        return { error: `${path} is ${this.isUntracked(repo, path) ? "untracked" : "new"}; confirming removal is required.` };
      }
      // From Changes a staged file keeps its staged edits.
      if (!staged || input.staged) drop.add(path);
      else if (!repo.editedSinceStaged?.includes(path)) {
        return { error: `${path} has only staged changes. Discard it under Staged.` };
      }
    }
    repo.editedSinceStaged = repo.editedSinceStaged?.filter((path) => !input.paths.includes(path));
    repo.discards = [
      ...(repo.discards ?? []),
      { paths: [...input.paths], untracked: input.untracked === true, staged: input.staged === true },
    ];
    repo.working = repo.working.filter((file) => !drop.has(file.file));
    repo.staged = (repo.staged ?? []).filter((path) => !drop.has(path));
    repo.untracked = (repo.untracked ?? []).filter((path) => !drop.has(path));
    this.emit("filesystem.changed", directory);
    return { error: null };
  }

  commit(directory: string, input: { message: string; amend?: boolean }): GitCommitPayload {
    const repo = this.repo(directory);
    if (repo.provider !== "git") return { error: "Not a Git repository." };
    const message = input.message.trim();
    if (!message) return { error: "A commit message is required." };
    const staged = new Set(repo.staged ?? []);
    if (staged.size === 0) return { error: "Nothing is staged for commit." };
    repo.commitMessages = [...(repo.commitMessages ?? []), message];
    const committed = repo.working.filter((file) => staged.has(file.file));
    repo.working = repo.working.filter((file) => !staged.has(file.file));
    repo.staged = [];
    repo.untracked = (repo.untracked ?? []).filter((path) => !staged.has(path));
    repo.committed = [...repo.committed, ...committed];
    const sha = `${(repo.commits?.length ?? 0) + 1}`.padStart(7, "a");
    repo.commits = [
      {
        sha,
        shortSha: sha.slice(0, 7),
        subject: message,
        authorName: "Fixture Author",
        authorDate: new Date().toISOString(),
        isOnRemote: false,
        files: committed,
      },
      ...(repo.commits ?? []),
    ];
    repo.ahead = (repo.ahead ?? 0) + 1;
    this.emit("filesystem.changed", directory);
    return { error: null, sha };
  }

  checkoutBranch(
    directory: string,
    input: { branch: string; create?: boolean; startPoint?: string },
  ): GitBranchCheckoutPayload {
    const repo = this.repo(directory);
    if (repo.provider !== "git") return { error: "Not a Git repository.", reason: "invalid" };
    const name = input.branch.trim();
    if (!name) return { error: "Enter a valid branch name.", reason: "invalid" };
    if (!input.create && name !== repo.branch.current && !(repo.branches ?? []).includes(name)) {
      return { error: `Branch ${name} was not found.`, reason: "not_found" };
    }
    const dirty = repo.working.some((file) => !this.isUntracked(repo, file.file));
    if (dirty && !input.create) {
      return { error: "Uncommitted changes would be overwritten. Commit them or stash them first.", reason: "dirty" };
    }
    if (repo.branch.current && (repo.branches ?? []).includes(repo.branch.current) === false && name !== repo.branch.current) {
      // keep the list simple: the previous branch becomes switchable
      repo.branches = [...new Set([...(repo.branches ?? []), repo.branch.current])];
    }
    repo.branches = (repo.branches ?? []).filter((entry) => entry !== name);
    repo.branch.current = name;
    repo.upstream = null;
    repo.ahead = 0;
    this.emit("filesystem.changed", directory);
    return { error: null, branch: name, reason: null };
  }

  stash(directory: string, input: { action: "push" | "pop" | "find"; message?: string; entry?: string }): GitStashPayload {
    const repo = this.repo(directory);
    if (repo.provider !== "git") return { error: "Not a Git repository." };
    if (input.action === "find") {
      const branch = repo.branch.current;
      const index = (repo.stashes ?? []).findLastIndex(
        (message, i) => repo.stashedOn?.[i] === branch && message.startsWith(SWITCH_STASH_PREFIX),
      );
      return { error: null, entry: index < 0 ? null : `stash-${index}` };
    }
    if (input.action === "push") {
      if (repo.working.length === 0) return { error: "No local changes to stash." };
      const message = (input.message ?? "").trim() || "hoorse: work in progress";
      repo.stashes = [...(repo.stashes ?? []), message];
      repo.stashedOn = [...(repo.stashedOn ?? []), repo.branch.current ?? ""];
      repo.working = [];
      repo.staged = [];
      repo.untracked = [];
      this.emit("filesystem.changed", directory);
      return { error: null };
    }
    if ((repo.stashes ?? []).length === 0) return { error: "No stash entries found." };
    const index = input.entry ? Number(input.entry.slice("stash-".length)) : repo.stashes!.length - 1;
    repo.stashes = repo.stashes!.filter((_, i) => i !== index);
    repo.stashedOn = repo.stashedOn?.filter((_, i) => i !== index);
    repo.working = [...defaultFakeRepo().working];
    this.emit("filesystem.changed", directory);
    return { error: null };
  }

  sync(directory: string, action: "fetch" | "pull" | "push"): GitSyncPayload {
    const repo = this.repo(directory);
    if (repo.provider !== "git") return { ok: false, error: "Not a Git repository." };
    repo.syncs = [...(repo.syncs ?? []), action];
    if (action === "fetch") return { ok: true, error: null, summary: "Fetched from origin" };
    if (action === "pull") {
      repo.behind = 0;
      return { ok: true, error: null, summary: "Fast-forward" };
    }
    if (!repo.upstream) {
      const branch = repo.branch.current ?? "main";
      repo.upstream = `origin/${branch}`;
      return { ok: true, error: null, summary: `Published ${branch} to origin` };
    }
    repo.ahead = 0;
    return { ok: true, error: null, summary: "Pushed to " + repo.upstream };
  }

  /** Native VCS routes; undefined when the path is not one of them. */
  route(method: string, path: string, query: (key: string) => string | undefined): unknown {
    if (method !== "GET" || (path !== "/api/vcs" && path !== "/api/vcs/diff" && path !== "/api/vcs/status")) return undefined;
    const directory = query("location[directory]") ?? "";
    const location = { directory };
    const repo = this.repo(directory);
    if (path === "/api/vcs") return { location, data: { ...(repo.provider ? { provider: repo.provider } : {}), branch: repo.branch } };
    // `vcs.status`: the working tree's files with their counts, without patches.
    if (path === "/api/vcs/status")
      return { location, data: repo.provider === "git" ? repo.working.map(({ file, additions, deletions, status }) => ({ file, additions, deletions, status })) : [] };
    const mode = query("mode");
    if (mode !== "working" && mode !== "branch" && mode !== "committed")
      throw new FakeGitError(400, { name: "BadRequest", data: { message: `Expected "working" | "branch" | "committed", got ${mode}` } });
    const untracked = query("untracked");
    if (untracked !== undefined && untracked !== "files" && untracked !== "folders")
      throw new FakeGitError(400, { name: "BadRequest", data: { message: `Expected "files" | "folders", got ${untracked}` } });
    const context = query("context");
    if (context !== undefined && !/^\d+$/.test(context))
      throw new FakeGitError(400, { name: "BadRequest", data: { message: `Expected a number of context lines, got ${context}` } });
    if (repo.provider !== "git") return { location, data: [] };
    if (repo.diffRefusal) throw new FakeGitError(503, { name: "VcsError", data: { message: repo.diffRefusal } });
    if (repo.tooLarge) throw Object.assign(new Error("The diff is too large"), { code: "too_large" });
    const rows = mode === "working" ? repo.working : mode === "committed" ? repo.committed : [...repo.committed, ...repo.working];
    return { location, data: rows.map((row) => ({ ...row })) };
  }
}
