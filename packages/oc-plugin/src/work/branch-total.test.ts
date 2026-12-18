import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { branchTotalOf, defaultBaseRef, readBranchNumstat } from "./branch-total";
import { createBranchFixture, lines } from "./branch-fixtures";
import { clearWorkCache } from "./cache";
import { addWorktree, createFixtureRepo, fixtureGit, fixtureRoot } from "./repo-fixtures";
import { parseNumstat, readRepoGit } from "./repo-state";

let root: string;
beforeEach(async () => {
  root = await fixtureRoot("branch-total");
  clearWorkCache();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const sum = async (dir: string) => {
  const numstat = await readBranchNumstat(dir);
  return numstat === undefined ? undefined : parseNumstat(numstat);
};

test("the tracked lines since main are the branch's commits plus its uncommitted changes", async () => {
  const dir = await createBranchFixture(root);
  expect(await defaultBaseRef(dir)).toBe("main");
  expect(await sum(dir)).toEqual({ added: 13, removed: 2 });
});

test("a staged new file counts, as it does for the pill", async () => {
  const dir = await createBranchFixture(root);
  await writeFile(join(dir, "staged.txt"), lines(5, "staged"));
  await fixtureGit(dir, "add", "staged.txt");
  expect(await sum(dir)).toEqual({ added: 18, removed: 2 });
});

test("a rename counts as the whole file gone and the whole file new, as it does for the pill", async () => {
  const dir = await createFixtureRepo(root, "moved");
  await fixtureGit(dir, "checkout", "-b", "feature");
  await fixtureGit(dir, "mv", "README.md", "MOVED.md");
  expect(await sum(dir)).toEqual({ added: 1, removed: 1 });
});

test("the default branch with nothing ahead has a numstat equal to its uncommitted lines", async () => {
  const dir = await createFixtureRepo(root, "plain");
  await writeFile(join(dir, "README.md"), "initial\nmore\n");
  expect(await sum(dir)).toEqual({ added: 1, removed: 0 });
});

test("a clone's default branch is its origin/HEAD, read without asking git", async () => {
  const upstream = await createFixtureRepo(root, "upstream", { branch: "trunk" });
  const clone = join(root, "clone");
  await fixtureGit(root, "clone", upstream, clone);
  await fixtureGit(clone, "checkout", "-b", "feature");
  await writeFile(join(clone, "x.txt"), lines(3, "x"));
  await fixtureGit(clone, "add", ".");
  await fixtureGit(clone, "commit", "-m", "x");
  expect(await defaultBaseRef(clone)).toBe("origin/trunk");
  expect(await sum(clone)).toEqual({ added: 3, removed: 0 });
});

test("a repository with master and no main compares with master; one with neither compares with nothing", async () => {
  const old = await createFixtureRepo(root, "old", { branch: "master" });
  await fixtureGit(old, "checkout", "-b", "topic");
  expect(await defaultBaseRef(old)).toBe("master");
  const odd = await createFixtureRepo(root, "odd", { branch: "trunk" });
  expect(await defaultBaseRef(odd)).toBeUndefined();
  expect(await sum(odd)).toBeUndefined();
});

test("init.defaultBranch names the default branch when the remote does not", async () => {
  const dir = await createFixtureRepo(root, "configured", { branch: "trunk" });
  await fixtureGit(dir, "config", "init.defaultBranch", "trunk");
  expect(await defaultBaseRef(dir)).toBe("trunk");
});

test("a branch with no merge base with the default branch has no total", async () => {
  const dir = await createFixtureRepo(root, "unrelated");
  await fixtureGit(dir, "checkout", "--orphan", "island");
  await writeFile(join(dir, "island.txt"), "alone\n");
  await fixtureGit(dir, "add", "island.txt");
  await fixtureGit(dir, "commit", "-m", "island");
  expect(await sum(dir)).toBeUndefined();
});

test("a history with two merge bases still has a total, from the one git merge-base names, as the pill has", async () => {
  const dir = await createFixtureRepo(root, "criss");
  await fixtureGit(dir, "branch", "side");
  await writeFile(join(dir, "m.txt"), "m\n");
  await fixtureGit(dir, "add", "m.txt");
  await fixtureGit(dir, "commit", "-m", "m1");
  const m1 = (await fixtureGit(dir, "rev-parse", "HEAD")).trim();
  await fixtureGit(dir, "checkout", "side");
  await writeFile(join(dir, "s.txt"), "s\n");
  await fixtureGit(dir, "add", "s.txt");
  await fixtureGit(dir, "commit", "-m", "s1");
  await fixtureGit(dir, "checkout", "main");
  await fixtureGit(dir, "merge", "--no-edit", "side");
  await fixtureGit(dir, "checkout", "side");
  await fixtureGit(dir, "merge", "--no-edit", m1);
  expect(
    (await fixtureGit(dir, "merge-base", "--all", "main", "side")).trim().split("\n"),
  ).toHaveLength(2);
  expect(await sum(dir)).toEqual({ added: 1, removed: 0 });
});

test("the total adds the untracked lines and says nothing the uncommitted row does not", () => {
  expect(branchTotalOf({ added: 13, removed: 2 }, 4, { added: 7, removed: 0 })).toEqual({
    added: 17,
    removed: 2,
  });
  // No commits since the base: the same figures as the uncommitted row.
  expect(branchTotalOf({ added: 3, removed: 1 }, 4, { added: 7, removed: 1 })).toBeUndefined();
  expect(branchTotalOf({ added: 0, removed: 0 }, 0, { added: 0, removed: 0 })).toBeUndefined();
  // Commits that cancel out with changes not committed yet leave nothing to show, as in the pill.
  expect(branchTotalOf({ added: 0, removed: 0 }, 0, { added: 0, removed: 5 })).toBeUndefined();
});

test("a branch two commits ahead with uncommitted and untracked lines: the branch row's total is +17 −2 and the uncommitted row +7 −0", async () => {
  const dir = await createBranchFixture(root, { untracked: true });
  const state = await readRepoGit({ folder: dir, linkedRepos: [] });
  if (state.kind !== "tree") throw new Error(`expected a work tree, got ${state.kind}`);
  expect(state.checkout).toMatchObject({
    branch: "feature",
    files: 2,
    added: 7,
    removed: 0,
    total: { added: 17, removed: 2 },
  });
});

test("the default branch with nothing ahead has no total, with or without uncommitted lines", async () => {
  const dir = await createBranchFixture(root, { untracked: true });
  await fixtureGit(dir, "stash", "--include-untracked");
  await fixtureGit(dir, "checkout", "main");
  await writeFile(join(dir, "wip.txt"), lines(3, "wip"));
  const dirty = await readRepoGit({ folder: dir, linkedRepos: [] });
  if (dirty.kind !== "tree") throw new Error(`expected a work tree, got ${dirty.kind}`);
  expect(dirty.checkout).toMatchObject({ branch: "main", added: 3, removed: 0 });
  expect(dirty.checkout.total).toBeUndefined();
  await rm(join(dir, "wip.txt"));
  clearWorkCache();
  const clean = await readRepoGit({ folder: dir, linkedRepos: [] });
  if (clean.kind !== "tree") throw new Error(`expected a work tree, got ${clean.kind}`);
  expect(clean.checkout.total).toBeUndefined();
});

test("a nested checkout and its linked worktree each carry their own branch's total", async () => {
  const own = await createFixtureRepo(root, "outer");
  const nested = await createBranchFixture(own, { name: "app", untracked: true });
  const worktree = await addWorktree(nested, join(own, "app-wt"), "chore/wt");
  await writeFile(join(worktree, "wt.txt"), lines(3, "wt"));
  await fixtureGit(worktree, "add", "wt.txt");
  await fixtureGit(worktree, "commit", "-m", "wt");
  await writeFile(join(worktree, "wip.txt"), lines(2, "wip"));
  const state = await readRepoGit({ folder: own, linkedRepos: [] });
  if (state.kind !== "checkouts") throw new Error(`expected checkouts, got ${state.kind}`);
  const clone = state.shown.find((checkout) => checkout.name === "app");
  expect(clone).toMatchObject({ added: 7, removed: 0, total: { added: 17, removed: 2 } });
  // The worktree's branch holds the clone's feature commits (+10 −2) and its own (+3), plus 2 untracked lines.
  expect(clone?.worktreeList?.[0]).toMatchObject({
    branch: "chore/wt",
    added: 2,
    removed: 0,
    total: { added: 15, removed: 2 },
  });
});
