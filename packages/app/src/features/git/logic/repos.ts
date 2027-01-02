// Commits ahead of the base's totals, and the branch-mode equivalent of the composer pill:
// uncommitted changes (from git.status) + commits ahead of base (from git.commits), each labelled.
// The pill (native vcs.diff branch mode) is not used for per-repo numbers because it only counts the
// folder it was asked about and returns nothing for a parent folder of repositories.
import type { GitCommit, GitFileStatus } from "@hoorse/protocol/git";
import { uncommittedTotals } from "./files";

export interface UncommittedPart {
  files: number;
  additions: number;
  deletions: number;
}

export interface AheadPart {
  commits: number;
  baseRef: string | null;
  additions: number;
  deletions: number;
}

export interface RepoBranchTotals {
  uncommitted: UncommittedPart;
  ahead: AheadPart;
  total: { additions: number; deletions: number };
}

/** The line counts of the commits ahead of the base: the sum of their per-file counts (additions/deletions). */
export function aheadTotals(commits: readonly GitCommit[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const commit of commits) {
    for (const file of commit.files ?? []) {
      additions += file.additions;
      deletions += file.deletions;
    }
  }
  return { additions, deletions };
}

/** The two labelled parts of a repository's branch-mode totals and their sum. */
export function repoBranchTotals(input: {
  files: readonly GitFileStatus[];
  commits: readonly GitCommit[];
  baseRef: string | null;
  /** The daemon's net lines since the base; without them (no base, or a diff too big to count) the commits' lines are summed. */
  total?: { additions: number; deletions: number };
}): RepoBranchTotals {
  const uncommitted = uncommittedTotals(input.files);
  const ahead = input.total ?? aheadTotals(input.commits);
  return {
    uncommitted: { files: uncommitted.count, additions: uncommitted.additions, deletions: uncommitted.deletions },
    ahead: { commits: input.commits.length, baseRef: input.baseRef, additions: ahead.additions, deletions: ahead.deletions },
    total: { additions: uncommitted.additions + ahead.additions, deletions: uncommitted.deletions + ahead.deletions },
  };
}

/** Sum of several repositories' branch totals (the composer pill in a folder of repositories). */
export function sumBranchTotals(list: readonly { additions: number; deletions: number }[]): { additions: number; deletions: number } {
  return list.reduce(
    (total, item) => ({ additions: total.additions + item.additions, deletions: total.deletions + item.deletions }),
    { additions: 0, deletions: 0 },
  );
}

/**
 * The repository the Changes tab selects first: the session folder's own (containing) repository if
 * it has changes, else the first repository with changes, else the containing repository, else the
 * first discovered one. Returns undefined when there are no repositories.
 */
export function pickInitialRepo<T extends { root: string; changed?: number; containing?: boolean }>(repos: readonly T[]): T | undefined {
  if (repos.length === 0) return undefined;
  const own = repos.find((repo) => repo.containing);
  if (own && (own.changed ?? 0) > 0) return own;
  const firstChanged = repos.find((repo) => (repo.changed ?? 0) > 0);
  if (firstChanged) return firstChanged;
  return own ?? repos[0];
}

/**
 * Sort for the repo switcher: repositories with changes first; ties keep the containing repository
 * first and the rest in discovery order (stable).
 */
export function sortReposForSwitcher<T extends { root: string; changed?: number; containing?: boolean }>(repos: readonly T[]): T[] {
  return repos
    .map((repo, index) => ({ repo, index }))
    .sort((a, b) => {
      const changedDelta = Number((b.repo.changed ?? 0) > 0) - Number((a.repo.changed ?? 0) > 0);
      if (changedDelta !== 0) return changedDelta;
      const ownDelta = Number(a.repo.containing === true) - Number(b.repo.containing === true);
      if (ownDelta !== 0) return ownDelta;
      return a.index - b.index;
    })
    .map((entry) => entry.repo);
}

/** A repository's label in the switcher: its path relative to the session folder, or its name for the folder itself. */
export function repoDisplayLabel(repo: { rel?: string; name: string }): string {
  const rel = repo.rel?.trim();
  if (!rel || rel === ".") return repo.name;
  return rel;
}
