// The composer pill's totals for a folder that holds repositories (or is a subfolder of one):
// discovery (`git.repos`) -> each repository's uncommitted counts (`git.status`) + commits ahead of
// base (`git.commits`), summed. The native single-folder VCS read cannot see repositories below the
// folder and counts only the subfolder it is asked about, so the pill uses this when discovery says
// the folder is not exactly one repository root.
import type { HostStore } from "../../../core";
import type { GitRepo } from "@hoorse/protocol/git";
import { repoBranchTotals, sumBranchTotals } from "./repos";

/** True when discovery found more than one repository, or one whose root is not the folder itself. */
export function needsRepoSum(repos: readonly { root: string }[], directory: string): boolean {
  if (repos.length > 1) return true;
  if (repos.length === 0) return false;
  const trimmed = directory.replace(/\/+$/, "");
  return repos[0]!.root.replace(/\/+$/, "") !== trimmed;
}

/** Per-repository branch totals of a discovered list, and the sum of all of them. */
export interface RepoFolderTotals {
  additions: number;
  deletions: number;
  /** Roots whose branch total has at least one changed line (uncommitted or ahead). */
  changedRoots: string[];
}

/** The branch totals of every discovered repository in or around \`directory\`, summed. */
export async function sumReposBranchTotals(host: HostStore, repos: readonly GitRepo[]): Promise<RepoFolderTotals | null> {
  if (repos.length === 0) return null;
  const totals = await Promise.all(
    repos.map(async (repo) => {
      const [status, commits] = await Promise.all([
        host.git.status(repo.root),
        host.git.commits(repo.root, { limit: 200 }),
      ]);
      if (!status.isRepo) return { root: repo.root, additions: 0, deletions: 0 };
      const total = repoBranchTotals({
        files: status.files ?? [],
        commits: commits.commits ?? [],
        baseRef: commits.baseRef ?? null,
      }).total;
      return { root: repo.root, ...total };
    }),
  );
  const summed = sumBranchTotals(totals);
  return {
    ...summed,
    changedRoots: totals.filter((repo) => repo.additions > 0 || repo.deletions > 0).map((repo) => repo.root),
  };
}
