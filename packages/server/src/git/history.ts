import type { GitBranch, GitCommit, GitFileChangeKind, GitFileDiff } from "@hoorse/protocol/git";
import { defaultBaseRef } from "hoorse-oc-plugin/src/work/branch-total.js";
import { parseNumstat } from "./numstat.js";
import { currentBranch, resolveRepository, runGit } from "./run.js";

const DEFAULT_BRANCH_LIMIT = 100;
const DEFAULT_COMMIT_LIMIT = 50;
const MAX_FILES_PER_COMMIT = 100;

/** Local branches with their upstream and ahead/behind counts. */
export async function listBranches(
  directory: string,
  search?: string,
  limit?: number,
): Promise<{ current: string | null; branches: GitBranch[]; error: string | null }> {
  const found = await resolveRepository(directory);
  if ("error" in found) return { current: null, branches: [], error: found.error };
  const root = found.root;
  const [current, refs] = await Promise.all([
    currentBranch(root),
    runGit(root, [
      "--no-optional-locks",
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname:lstrip=2)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(subject)%00%(committerdate:iso-strict)%00%(HEAD)",
      "refs/heads",
    ]),
  ]);
  if (refs.code !== 0)
    return { current: null, branches: [], error: refs.stderr.trim() || "git for-each-ref failed" };
  const needle = search?.trim().toLowerCase() ?? "";
  const max = limit ?? DEFAULT_BRANCH_LIMIT;
  const branches: GitBranch[] = [];
  for (const line of refs.stdout.split("\n")) {
    const branch = parseBranchLine(line, current);
    if (!branch) continue;
    if (needle && !branch.name.toLowerCase().includes(needle)) continue;
    branches.push(branch);
    if (branches.length >= max) break;
  }
  return { current, branches, error: null };
}

function parseBranchLine(line: string, current: string | null): GitBranch | null {
  if (!line) return null;
  const [name, upstream, track, subject, committedAt, isHead] = line.split("\0");
  if (!name) return null;
  const ahead = /ahead (\d+)/.exec(track ?? "")?.[1];
  const behind = /behind (\d+)/.exec(track ?? "")?.[1];
  return {
    name,
    current: isHead === "*" || name === current,
    upstream: upstream || null,
    ...(ahead !== undefined ? { ahead: Number(ahead) } : {}),
    ...(behind !== undefined ? { behind: Number(behind) } : {}),
    ...(subject ? { subject } : {}),
    ...(committedAt ? { committedAt } : {}),
  };
}

/**
 * The base the commits are counted from: the one asked for, else the default branch OpenCode and the
 * composer's pill compare with. A remote with no HEAD leaves that as a local branch, so its copy on
 * origin comes first: that is what unpushed commits are ahead of.
 */
async function resolveBase(root: string, explicit?: string): Promise<string | null> {
  const exists = async (ref: string) => {
    const verify = await runGit(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    return verify.code === 0;
  };
  if (explicit) return (await exists(explicit)) ? explicit : null;
  const chosen = await defaultBaseRef(root);
  const candidates = ["origin/main", "origin/master", "main", "master"];
  if (chosen) candidates.unshift(chosen);
  if (chosen && !chosen.startsWith("origin/")) candidates.unshift(`origin/${chosen}`);
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }
  return null;
}

/** The lines `HEAD` changed since `from`, a line rewritten by two commits counted once. */
async function netTotal(root: string, from: string) {
  const diff = await runGit(root, [
    "--no-optional-locks",
    "diff",
    "--no-ext-diff",
    "--no-renames",
    "--numstat",
    "-z",
    "-O/dev/null",
    from,
    "HEAD",
    "--",
  ]);
  if (diff.code !== 0 || diff.truncated) return undefined;
  const total = { additions: 0, deletions: 0 };
  for (const file of parseNumstat(diff.stdout).values()) {
    total.additions += file.additions;
    total.deletions += file.deletions;
  }
  return total;
}

export function fileChangeKind(status: string): GitFileChangeKind {
  switch (status[0]) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    case "T":
      return "typechange";
    case "U":
      return "unmerged";
    default:
      return "modified";
  }
}

/** One file of a `--raw --numstat -z` list. */
export interface ChangedFile {
  path: string;
  originalPath?: string;
  status: GitFileChangeKind;
  /** A merge's combined entry (`::`), whose patch starts `diff --cc`. */
  combined: boolean;
  additions: number;
  deletions: number;
  binary: boolean;
}

/**
 * One commit's `--raw --numstat -z` list, from `fields[start]` up to the next commit header
 * (`\x01`) or the end. A file is what has a raw entry: a merge also counts, against its first
 * parent, files it lists no entry for.
 */
export function parseChangedFiles(
  fields: readonly string[],
  start = 0,
): { files: ChangedFile[]; end: number } {
  const files: Omit<ChangedFile, "additions" | "deletions" | "binary">[] = [];
  const counts = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  let i = start;
  for (; i < fields.length; i++) {
    // `git log` puts a newline between the format and the first entry.
    const field = fields[i].replace(/^\n/, "");
    if (field.startsWith("\x01")) break;
    if (field.startsWith(":")) {
      // `:<modes> <ids> <status>`, then the path, or the old and new paths of a rename or a copy.
      const letters = field.slice(field.lastIndexOf(" ") + 1);
      const combined = field.startsWith("::");
      const originalPath = !combined && /^[RC]/.test(letters) ? fields[++i] : undefined;
      const path = fields[++i];
      // A list cut at the output cap can end inside an entry.
      if (!path) continue;
      const status = fileChangeKind(letters);
      files.push({ path, status, combined, ...(originalPath ? { originalPath } : {}) });
      continue;
    }
    const numstat = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(field);
    if (!numstat) continue;
    const [, additions, deletions] = numstat;
    let path = numstat[3];
    // A rename's counts name no path: the old and new ones follow.
    if (!path) path = fields[(i += 2)];
    counts.set(path, {
      additions: Number(additions) || 0,
      deletions: Number(deletions) || 0,
      binary: additions === "-",
    });
  }
  const none = { additions: 0, deletions: 0, binary: false };
  const counted = files.map((file) => Object.assign(file, counts.get(file.path) ?? none));
  return { files: counted, end: i };
}

/** What the history and the commit viewer read the same way whatever the user's git config says. */
export const COMMIT_FLAGS = [
  "--root",
  "--no-renames",
  "--no-ext-diff",
  "--no-color",
  "--no-show-signature",
  "--ignore-submodules=none",
  "-O/dev/null",
];

const LOG = [
  "--no-optional-locks",
  "log",
  "-z",
  ...COMMIT_FLAGS,
  "--diff-merges=off",
  "--raw",
  "--numstat",
  "--format=%x01%H%x00%h%x00%s%x00%an%x00%aI",
];

type LoggedCommit = Omit<GitCommit, "isOnRemote">;

/** A commit's file as the history lists it: no patch. */
function listedFile(file: ChangedFile): GitFileDiff {
  const { path, originalPath, status, additions, deletions, binary } = file;
  const listed: GitFileDiff = { path, status, additions, deletions };
  if (originalPath) listed.originalPath = originalPath;
  if (binary) listed.binary = true;
  return listed;
}

/** The commits of one `LOG` output: five header fields each, then its files. */
function parseLog(stdout: string): LoggedCommit[] {
  const fields = stdout.split("\0");
  const commits: LoggedCommit[] = [];
  let i = 0;
  while (i + 4 < fields.length) {
    const [first, shortSha, subject, authorName, authorDate] = fields.slice(i, i + 5);
    const mark = first.startsWith("\n") ? first.slice(1) : first;
    if (!mark.startsWith("\x01") || !shortSha) break;
    const { files, end } = parseChangedFiles(fields, i + 5);
    i = end;
    commits.push({
      sha: mark.slice(1),
      shortSha,
      subject,
      authorName,
      authorDate,
      files: files.slice(0, MAX_FILES_PER_COMMIT).map(listedFile),
    });
  }
  return commits;
}

/** Up to `count` commits of `range` with their files, from as few `git log` runs as the output cap allows. */
async function logCommits(
  root: string,
  range: readonly string[],
  count: number,
): Promise<{ commits: LoggedCommit[] } | { error: string }> {
  const commits: LoggedCommit[] = [];
  for (;;) {
    const skip = commits.length;
    const log = await runGit(root, [
      ...LOG,
      `--skip=${skip}`,
      `--max-count=${count - skip}`,
      ...range,
    ]);
    if (log.code !== 0 && !log.truncated) return { error: log.stderr.trim() || "git log failed" };
    const page = parseLog(log.stdout);
    // The last commit of a cut output is partial: the next run starts with it.
    if (log.truncated && page.length > 1) page.pop();
    commits.push(...page);
    if (!log.truncated || page.length === 0 || commits.length >= count) return { commits };
  }
}

/**
 * Commits reachable from HEAD and not from the base (ahead of the base), newest first, with each
 * commit's files. When no base branch exists, the latest commits on the current branch.
 */
export async function listCommits(
  directory: string,
  base?: string,
  limit?: number,
): Promise<{
  baseRef: string | null;
  commits: GitCommit[];
  total?: { additions: number; deletions: number };
  error: string | null;
}> {
  const found = await resolveRepository(directory);
  if ("error" in found) return { baseRef: null, commits: [], error: found.error };
  const root = found.root;
  const head = await runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head.code !== 0) return { baseRef: null, commits: [], error: null };
  const baseRef = await resolveBase(root, base);
  if (base && !baseRef) return { baseRef: null, commits: [], error: "Base branch not found." };

  let range: string[] = ["HEAD"];
  let forkedAt: string | undefined;
  if (baseRef) {
    const mergeBase = await runGit(root, ["merge-base", baseRef, "HEAD"]);
    if (mergeBase.code !== 0) {
      return { baseRef, commits: [], error: mergeBase.stderr.trim() || "git merge-base failed" };
    }
    const sha = mergeBase.stdout.trim();
    if (sha === head.stdout.trim()) return { baseRef, commits: [], error: null };
    range = [`${sha}..HEAD`];
    forkedAt = sha;
  }
  const count = limit ?? DEFAULT_COMMIT_LIMIT;
  const [logged, local, total] = await Promise.all([
    logCommits(root, range, count),
    // The listed commits no remote-tracking branch holds: the same range, so none is missed.
    runGit(root, [
      "--no-optional-locks",
      "rev-list",
      `--max-count=${count}`,
      ...range,
      "--not",
      "--remotes",
    ]),
    forkedAt ? netTotal(root, forkedAt) : undefined,
  ]);
  if ("error" in logged) return { baseRef, commits: [], error: logged.error };
  const notOnRemote = new Set(local.stdout.split("\n"));
  const commits = logged.commits.map((commit) =>
    Object.assign(commit, { isOnRemote: local.code === 0 && !notOnRemote.has(commit.sha) }),
  );
  return { baseRef, commits, ...(total ? { total } : {}), error: null };
}
