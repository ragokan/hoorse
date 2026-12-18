// A branch's total change since it left the default branch, for the Repository section's branch row.
// It is the number the composer's diff pill shows for a folder that is one repository's root, and
// is read the way OpenCode's `vcs.diff` branch mode reads it (`opencode.vcs.git`): the default
// branch as `refs/remotes/<remote>/HEAD`, else `init.defaultBranch`, `main`, `master`; the merge
// base of that and HEAD; `git diff --no-renames --numstat` of the merge base against the working
// tree; and the lines of the untracked files, which the caller counts once for the uncommitted row.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runGit } from "./git";
import { commonDirOf } from "./repo-worktrees";
import type { LineTotal } from "./shared";

const REMOTE_HEAD = /^ref:\s*refs\/remotes\/(origin\/\S+)$/;

/** The lines of a git command's stdout, trimmed and without blanks. */
function linesOf(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** The remote OpenCode compares with: origin, else the only remote, else upstream, else the first. */
function pickRemote(names: readonly string[]): string | undefined {
  if (names.includes("origin")) return "origin";
  if (names.length === 1) return names[0];
  if (names.includes("upstream")) return "upstream";
  return names[0];
}

/**
 * The ref the branch is compared with, chosen as OpenCode chooses it. A clone's `origin/HEAD` is
 * read from its file, so the common case costs no git process; any other repository asks git.
 */
export async function defaultBaseRef(
  root: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const common = await commonDirOf(root);
  if (common) {
    try {
      const text = (await readFile(join(common, "refs/remotes/origin/HEAD"), "utf8")).trim();
      const head = REMOTE_HEAD.exec(text);
      if (head?.[1]) return head[1];
    } catch {
      // No origin/HEAD file: ask git below.
    }
  }
  const remotes = await runGit(["remote"], { cwd: root, signal });
  const remote = pickRemote(remotes.ok ? linesOf(remotes.stdout) : []);
  if (remote) {
    const symbolic = await runGit(["symbolic-ref", `refs/remotes/${remote}/HEAD`], {
      cwd: root,
      signal,
    });
    if (symbolic.ok) {
      const target = symbolic.stdout.trim().replace(/^refs\/remotes\//, "");
      if (target.startsWith(`${remote}/`) && target.length > remote.length + 1) return target;
    }
  }
  const heads = await runGit(["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"], {
    cwd: root,
    signal,
  });
  const branches = heads.ok ? linesOf(heads.stdout) : [];
  const configured = await runGit(["config", "init.defaultBranch"], { cwd: root, signal });
  const name = configured.ok ? configured.stdout.trim() : "";
  if (name && branches.includes(name)) return name;
  if (branches.includes("main")) return "main";
  if (branches.includes("master")) return "master";
  return undefined;
}

/**
 * `git diff --numstat` of the merge base of the default branch and HEAD against the working tree
 * (tracked files, staged or not), or undefined when there is no default branch, no merge base or
 * no HEAD. One git process once the default branch is known (see `defaultBaseRef`), two more when
 * the history has several merge bases.
 */
export async function readBranchNumstat(
  root: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const base = await defaultBaseRef(root, signal);
  if (!base || base.startsWith("-")) return undefined;
  const args = ["diff", "--no-ext-diff", "--no-renames", "--numstat"];
  const diff = await runGit([...args, "--merge-base", base], { cwd: root, signal });
  if (diff.ok) return diff.stdout;
  // Two merge bases (a history that merged both ways) fail `--merge-base`, where OpenCode takes the one
  // `git merge-base` names; no merge base at all fails this too, and ends here.
  const mergeBase = await runGit(["merge-base", base, "HEAD"], { cwd: root, signal });
  const sha = mergeBase.ok ? mergeBase.stdout.trim() : "";
  if (!sha) return undefined;
  const fallback = await runGit([...args, sha], { cwd: root, signal });
  return fallback.ok ? fallback.stdout : undefined;
}

/**
 * The branch row's total: the tracked lines since the merge base plus the untracked files' lines.
 * Absent when it says nothing the uncommitted row does not (no commits since the base, so the two
 * are the same figures) or nothing at all, as the pill shows nothing for no changed lines.
 */
export function branchTotalOf(
  tracked: LineTotal,
  untracked: number,
  uncommitted: LineTotal,
): LineTotal | undefined {
  const total = { added: tracked.added + untracked, removed: tracked.removed };
  if (total.added === 0 && total.removed === 0) return undefined;
  if (total.added === uncommitted.added && total.removed === uncommitted.removed) return undefined;
  return total;
}
