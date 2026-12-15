import type { GitBranch, GitCommit, GitFileChangeKind } from "@hoorse/protocol/git";
import { resolveRepository, runGit } from "./run.js";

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
  const [head, refs] = await Promise.all([
    runGit(root, ["--no-optional-locks", "symbolic-ref", "--quiet", "--short", "HEAD"]),
    runGit(root, [
      "--no-optional-locks",
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname:short)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(subject)%00%(committerdate:iso-strict)%00%(HEAD)",
      "refs/heads",
    ]),
  ]);
  if (refs.code !== 0)
    return { current: null, branches: [], error: refs.stderr.trim() || "git for-each-ref failed" };
  const current = head.code === 0 ? head.stdout.trim() || null : null;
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

/** Resolves the comparison base: an explicit ref, else origin/HEAD, else main/master when they exist. */
async function resolveBase(root: string, explicit?: string): Promise<string | null> {
  const candidates: string[] = [];
  if (explicit) candidates.push(explicit);
  const head = await runGit(root, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);
  if (head.code === 0 && head.stdout.trim()) candidates.push(head.stdout.trim());
  candidates.push("origin/main", "origin/master", "main", "master");
  for (const candidate of candidates) {
    if (explicit && candidate === explicit) {
      const verify = await runGit(root, [
        "rev-parse",
        "--verify",
        "--quiet",
        `${candidate}^{commit}`,
      ]);
      return verify.code === 0 ? candidate : null;
    }
    const verify = await runGit(root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `${candidate}^{commit}`,
    ]);
    if (verify.code === 0) return candidate;
  }
  return null;
}

function nameStatusKind(letter: string | undefined): GitFileChangeKind {
  switch (letter?.[0]) {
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

/** numstat -z entries (no renames): "add\tdel\tpath\0". */
function parseNumstat(
  stdout: string,
): { additions: number; deletions: number; binary: boolean; path: string }[] {
  const entries: { additions: number; deletions: number; binary: boolean; path: string }[] = [];
  let i = 0;
  while (i < stdout.length) {
    const tab1 = stdout.indexOf("\t", i);
    if (tab1 === -1) break;
    const tab2 = stdout.indexOf("\t", tab1 + 1);
    if (tab2 === -1) break;
    const add = stdout.slice(i, tab1);
    const del = stdout.slice(tab1 + 1, tab2);
    const nul = stdout.indexOf("\0", tab2 + 1);
    if (nul === -1) break;
    const binary = add === "-" || del === "-";
    entries.push({
      path: stdout.slice(tab2 + 1, nul),
      additions: binary ? 0 : Number.parseInt(add, 10) || 0,
      deletions: binary ? 0 : Number.parseInt(del, 10) || 0,
      binary,
    });
    i = nul + 1;
  }
  return entries;
}

/** Files one commit touched: status letters from diff-tree and line counts from numstat. No patches. */
async function commitFiles(
  root: string,
  sha: string,
  isRoot: boolean,
): Promise<NonNullable<GitCommit["files"]>> {
  const base = isRoot
    ? ["show", "--no-ext-diff", "--format="]
    : ["diff-tree", "--no-commit-id", "--no-ext-diff", "-r"];
  const [names, numstat] = await Promise.all([
    runGit(root, [...base, "--no-renames", "--name-status", "-z", sha]),
    runGit(root, [...base, "--no-renames", "--numstat", "-z", sha]),
  ]);
  if (names.code !== 0) return [];
  const nameParts = names.stdout.split("\0").filter((part) => part.length > 0);
  const stats = new Map(parseNumstat(numstat.stdout).map((entry) => [entry.path, entry]));
  const files: NonNullable<GitCommit["files"]> = [];
  for (let i = 0; i + 1 < nameParts.length && files.length < MAX_FILES_PER_COMMIT; i += 2) {
    const filePath = nameParts[i + 1]!;
    const stat = stats.get(filePath);
    files.push({
      path: filePath,
      status: nameStatusKind(nameParts[i]),
      additions: stat?.additions ?? 0,
      deletions: stat?.deletions ?? 0,
      ...(stat?.binary ? { binary: true } : {}),
    });
  }
  return files;
}

/**
 * Commits reachable from HEAD and not from the base (ahead of the base), newest first, with each
 * commit's files. When no base branch exists, the latest commits on the current branch.
 */
export async function listCommits(
  directory: string,
  base?: string,
  limit?: number,
): Promise<{ baseRef: string | null; commits: GitCommit[]; error: string | null }> {
  const found = await resolveRepository(directory);
  if ("error" in found) return { baseRef: null, commits: [], error: found.error };
  const root = found.root;
  const head = await runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head.code !== 0) return { baseRef: null, commits: [], error: null };
  const baseRef = await resolveBase(root, base);
  if (base && !baseRef) return { baseRef: null, commits: [], error: "Base branch not found." };

  let range: string[] = [];
  if (baseRef) {
    const mergeBase = await runGit(root, ["merge-base", baseRef, "HEAD"]);
    if (mergeBase.code !== 0) {
      return { baseRef, commits: [], error: mergeBase.stderr.trim() || "git merge-base failed" };
    }
    range = [`${mergeBase.stdout.trim()}..HEAD`];
  }
  const log = await runGit(root, [
    "--no-optional-locks",
    "log",
    `--max-count=${limit ?? DEFAULT_COMMIT_LIMIT}`,
    "--format=%H%x00%h%x00%s%x00%an%x00%aI",
    ...range,
    "HEAD",
  ]);
  if (log.code !== 0) return { baseRef, commits: [], error: log.stderr.trim() || "git log failed" };

  // Every commit reachable from any remote-tracking branch, read once.
  const remotes = await runGit(root, [
    "--no-optional-locks",
    "log",
    "--format=%H",
    "--remotes",
    "-n",
    "5000",
  ]);
  const onRemote = new Set(remotes.code === 0 ? remotes.stdout.split("\n").filter(Boolean) : []);

  const commits: GitCommit[] = [];
  for (const line of log.stdout.split("\n")) {
    if (!line) continue;
    const [sha, shortSha, subject, authorName, authorDate] = line.split("\0");
    if (!sha || !shortSha) continue;
    const parent = await runGit(root, ["rev-parse", "--verify", "--quiet", `${sha}^`]);
    const isRoot = parent.code !== 0;
    commits.push({
      sha,
      shortSha,
      subject: subject ?? "",
      authorName: authorName ?? "",
      authorDate: authorDate ?? "",
      isOnRemote: onRemote.has(sha),
      files: await commitFiles(root, sha, isRoot),
    });
  }
  return { baseRef, commits, error: null };
}
