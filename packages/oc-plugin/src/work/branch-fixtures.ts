// A repository for the branch total's tests: main with a 4-line file, and a branch two commits ahead
// of it (+10 −2) with 3 uncommitted lines and a 4-line untracked file, so the branch's total is +17 −2
// and its uncommitted lines are +7 −0.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createFixtureRepo, fixtureGit } from "./repo-fixtures";

export const lines = (count: number, tag: string) =>
  Array.from({ length: count }, (_, index) => `${tag} ${index + 1}\n`).join("");

/** `feature`: commits +6 (a 6-line file) and +4 −2 (two base lines out, four in), then 3 lines added uncommitted. */
export async function createBranchFixture(
  root: string,
  options: { name?: string; untracked?: boolean } = {},
): Promise<string> {
  const dir = await createFixtureRepo(root, options.name ?? "work");
  await writeFile(join(dir, "base.txt"), lines(4, "base"));
  await fixtureGit(dir, "add", ".");
  await fixtureGit(dir, "commit", "-m", "Base file");
  await fixtureGit(dir, "checkout", "-b", "feature");
  await writeFile(join(dir, "a.txt"), lines(6, "a"));
  await fixtureGit(dir, "add", ".");
  await fixtureGit(dir, "commit", "-m", "Add a");
  await writeFile(join(dir, "base.txt"), lines(2, "base") + lines(4, "new"));
  await fixtureGit(dir, "commit", "-am", "Change the base");
  await writeFile(join(dir, "a.txt"), lines(6, "a") + lines(3, "more"));
  if (options.untracked) await writeFile(join(dir, "new.txt"), lines(4, "untracked"));
  return dir;
}
