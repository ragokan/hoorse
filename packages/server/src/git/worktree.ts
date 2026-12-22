// What removing a worktree would lose. OpenCode creates worktrees on a detached HEAD and removes them
// without refusing, so a commit made there and on no branch, tag or remote is gone with the folder.
import type { GitWorktreeUnreachablePayload } from "@hoorse/protocol/git";
import { gitErrorText, resolveRepository, runGit } from "./run.js";

export async function unreachableCommits(
  directory: string,
): Promise<GitWorktreeUnreachablePayload> {
  const found = await resolveRepository(directory);
  if ("error" in found) return { error: found.error };
  const root = found.root;
  const counted = await runGit(root, [
    "rev-list",
    "HEAD",
    "--count",
    "--not",
    "--branches",
    "--tags",
    "--remotes",
  ]);
  if (counted.code !== 0) return { error: gitErrorText(counted, "git rev-list failed") };
  const count = Number(counted.stdout.trim());
  if (!count) return { error: null, count };
  const head = await runGit(root, ["rev-parse", "--short", "HEAD"]);
  if (head.code !== 0) return { error: gitErrorText(head, "git rev-parse failed") };
  const name = `kept-${head.stdout.trim()}`;
  let branch = name;
  for (
    let next = 2;
    (await runGit(root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0;
    next++
  )
    branch = `${name}-${next}`;
  return { error: null, count, branch };
}
