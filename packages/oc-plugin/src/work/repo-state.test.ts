import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { clearWorkCache } from "./cache";
import {
  parseLastCommit,
  parseNumstat,
  parsePorcelainV2,
  readRepoGit,
  workTreeRoot,
} from "./repo-state";
import { discoverCheckouts, scanCheckouts } from "./repo-scan";
import { REPO_SCAN, WORKTREE_LIST_MAX } from "./shared";
import {
  addWorktree,
  createCheckoutsFixture,
  createFixtureRepo,
  createPlainFolder,
  createWorkTreeFixture,
  createWorktreesFixture,
  fixtureGit,
  fixtureRoot,
} from "./repo-fixtures";

let root: string;
const savedPath = process.env.PATH;

beforeEach(async () => {
  root = await fixtureRoot();
  clearWorkCache();
});

afterEach(async () => {
  process.env.PATH = savedPath;
  clearWorkCache();
  await rm(root, { recursive: true, force: true });
});

test("parsePorcelainV2 reads branch, upstream, ahead/behind and counts entries", () => {
  const stdout = [
    "# branch.oid 1234567890abcdef",
    "# branch.head feature/card",
    "# branch.upstream backup/feature/card",
    "# branch.ab +2 -1",
    "1 .M N... 100644 100644 100644 aaaa bbbb README.md",
    "2 R. N... 100644 100644 100644 aaaa bbbb R100 new.txt\told.txt",
    "? draft.md",
    "? other.md",
    "",
  ].join("\n");
  expect(parsePorcelainV2(stdout)).toEqual({
    branch: "feature/card",
    upstream: "backup/feature/card",
    ahead: 2,
    behind: 1,
    files: 4,
  });
  expect(parsePorcelainV2("# branch.head (detached)\n")).toEqual({
    branch: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    files: 0,
  });
});

test("parseNumstat sums lines and skips binary entries", () => {
  expect(parseNumstat("12\t3\tREADME.md\n-\t-\timage.png\n4\t0\tdraft.md\n")).toEqual({
    added: 16,
    removed: 3,
  });
  expect(parseNumstat("")).toEqual({ added: 0, removed: 0 });
});

test("parseLastCommit splits sha, subject and epoch seconds", () => {
  expect(parseLastCommit("abc123\x00Fix the widget\x001767000000\n")).toEqual({
    sha: "abc123",
    subject: "Fix the widget",
    at: 1_767_000_000_000,
  });
  expect(parseLastCommit("")).toBeUndefined();
});

test("a work tree reports branch, upstream, ahead/behind, uncommitted files, numstat and last commit", async () => {
  const fixture = await createWorkTreeFixture(root, "work");
  const state = await readRepoGit({ folder: fixture.dir, linkedRepos: [] });
  expect(state.kind).toBe("tree");
  if (state.kind !== "tree") return;
  const checkout = state.checkout;
  expect(checkout.path).toBe(fixture.dir);
  expect(checkout.name).toBe("work");
  expect(checkout.rel).toBe(".");
  expect(checkout.branch).toBe("feature/card");
  expect(checkout.upstream).toBe("backup/feature/card");
  expect(checkout.ahead).toBe(1);
  expect(checkout.behind).toBe(1);
  // README.md modified + draft.md untracked.
  expect(checkout.files).toBe(2);
  // README.md: 2 added lines, 1 removed. The untracked file's lines are not counted.
  expect(checkout.added).toBe(2);
  expect(checkout.removed).toBe(1);
  expect(checkout.last?.subject).toBe("Local change");
  expect(checkout.last?.sha).toMatch(/^[0-9a-f]{7,}$/);
  expect(checkout.last?.at).toBe(Date.UTC(2026, 0, 2, 3, 4, 5));
  expect(checkout.remote).toBe("acme/widget");
  // No gh ran (gh is "ok" but no remote lookup was made here): pr is absent.
  expect(checkout.pr).toBeUndefined();
});

test("a folder inside a work tree uses its root and the folder's rel path", async () => {
  const fixture = await createWorkTreeFixture(root, "inside");
  const nested = join(fixture.dir, "packages", "app");
  await mkdir(nested, { recursive: true });
  const state = await readRepoGit({ folder: nested, linkedRepos: [] });
  expect(state.kind).toBe("tree");
  if (state.kind !== "tree") return;
  expect(state.checkout.path).toBe(fixture.dir);
  // rel is relative to the session's folder (the checkout root is two levels up).
  expect(state.checkout.rel).toBe("../..");
  expect(state.checkout.branch).toBe("feature/card");
});

test("a detached HEAD has no branch and no upstream", async () => {
  const fixture = await createWorkTreeFixture(root, "detached");
  await fixtureGit(fixture.dir, "checkout", "--detach");
  const state = await readRepoGit({ folder: fixture.dir, linkedRepos: [] });
  expect(state.kind).toBe("tree");
  if (state.kind !== "tree") return;
  expect(state.checkout.branch).toBeNull();
  expect(state.checkout.upstream).toBeNull();
  expect(state.checkout.ahead).toBe(0);
  expect(state.checkout.behind).toBe(0);
});

test("a branch with no upstream reports zero ahead/behind", async () => {
  const fixture = await createWorkTreeFixture(root, "noupstream");
  await fixtureGit(fixture.dir, "branch", "--unset-upstream");
  const state = await readRepoGit({ folder: fixture.dir, linkedRepos: [] });
  expect(state.kind).toBe("tree");
  if (state.kind !== "tree") return;
  expect(state.checkout.branch).toBe("feature/card");
  expect(state.checkout.upstream).toBeNull();
  expect(state.checkout.ahead).toBe(0);
  expect(state.checkout.behind).toBe(0);
});

test("a folder of checkouts: scan bounds, skipping hidden, node_modules and depth>2", async () => {
  const fixture = await createCheckoutsFixture(root, "rendair");
  const found = await scanCheckouts(fixture.folder);
  const names = found.map((entry) => entry.rel).toSorted();
  expect(names).toEqual(["ahead-one", "changed-one", "clean-one", "group/delta", "linked-one"]);
  // Hidden, node_modules and depth-3 checkouts were skipped.
  expect(found.some((entry) => entry.path === fixture.skipped.hidden)).toBe(false);
  expect(found.some((entry) => entry.path === fixture.skipped.modules)).toBe(false);
  expect(found.some((entry) => entry.path === fixture.skipped.deep)).toBe(false);
});

test("folder of checkouts: shown are linked or changed or ahead; the rest are others", async () => {
  const fixture = await createCheckoutsFixture(root, "rendair");
  const state = await readRepoGit({ folder: fixture.folder, linkedRepos: ["acme/widget"] });
  expect(state.kind).toBe("checkouts");
  if (state.kind !== "checkouts") return;
  expect(state.root).toBe("rendair");
  // Sorted by changes (files) then name: changed-one has 3 uncommitted files; ahead-one and
  // linked-one have 0 files and sort by name.
  expect(state.shown.map((c) => c.name)).toEqual(["changed-one", "ahead-one", "linked-one"]);
  const changed = state.shown.find((c) => c.name === "changed-one")!;
  expect(changed.files).toBe(3);
  expect(changed.added).toBe(2);
  expect(changed.removed).toBe(1);
  expect(changed.rel).toBe("changed-one");
  const ahead = state.shown.find((c) => c.name === "ahead-one")!;
  expect(ahead.ahead).toBe(1);
  expect(ahead.files).toBe(0);
  const linked = state.shown.find((c) => c.name === "linked-one")!;
  expect(linked.remote).toBe("acme/widget");
  expect(linked.rel).toBe("linked-one");
  // Others: clean-one and group/delta.
  expect(state.others.map((o) => o.rel)).toEqual(["clean-one", "group/delta"]);
  expect(state.others[0]).toEqual({
    path: fixture.clean,
    name: "clean-one",
    rel: "clean-one",
    branch: "main",
  });
  expect(state.others[1]?.branch).toBe("main");
});

test("a linked ref keeps a clean checkout shown even with no changes; an unrelated repo hides it", async () => {
  const fixture = await createCheckoutsFixture(root, "repos");
  const unrelated = await readRepoGit({ folder: fixture.folder, linkedRepos: ["other/thing"] });
  if (unrelated.kind !== "checkouts") throw new Error("expected checkouts");
  expect(unrelated.shown.map((c) => c.name)).not.toContain("linked-one");
  expect(unrelated.others.map((o) => o.rel)).toContain("linked-one");
  const related = await readRepoGit({ folder: fixture.folder, linkedRepos: ["ACME/Widget"] });
  if (related.kind !== "checkouts") throw new Error("expected checkouts");
  expect(related.shown.map((c) => c.name)).toContain("linked-one");
  // Case-insensitive matching.
  expect(related.others.map((o) => o.rel)).not.toContain("linked-one");
});

test("a plain folder (no git repository, no checkouts) is null", async () => {
  const folder = await createPlainFolder(root, "plain");
  expect(await readRepoGit({ folder, linkedRepos: [] })).toEqual({ kind: "none" });
  // An empty folder is also none.
  const empty = join(root, "empty");
  await mkdir(empty, { recursive: true });
  expect(await readRepoGit({ folder: empty, linkedRepos: [] })).toEqual({ kind: "none" });
});

test("git absent: workTreeRoot reports gitMissing and repo state is null without throwing", async () => {
  const folder = await createPlainFolder(root, "plain");
  const emptyBin = join(root, "empty-bin");
  await mkdir(emptyBin, { recursive: true });
  process.env.PATH = emptyBin;
  try {
    const tree = await workTreeRoot(folder);
    expect(tree).toEqual({ root: null, gitMissing: true });
    expect(await readRepoGit({ folder, linkedRepos: [] })).toEqual({ kind: "none" });
  } finally {
    process.env.PATH = savedPath;
  }
});

test("the home directory, its ancestors and / are never scanned or reported as a repo", async () => {
  const home = join(root, "home");
  const parent = root;
  const checkoutsHome = join(home, "repos");
  await mkdir(checkoutsHome, { recursive: true });
  await createWorkTreeFixture(checkoutsHome, "widget");
  const savedHome = process.env.HOME;
  process.env.HOME = home;
  try {
    // $HOME itself is guarded even when it holds checkouts.
    expect(await readRepoGit({ folder: home, linkedRepos: [] })).toEqual({ kind: "none" });
    expect(await scanCheckouts(home)).toEqual([]);
    // An ancestor of home is guarded too (the fixture root is the parent of $HOME here).
    expect(await readRepoGit({ folder: parent, linkedRepos: [] })).toEqual({ kind: "none" });
    // The filesystem root is guarded.
    expect(await readRepoGit({ folder: "/", linkedRepos: [] })).toEqual({ kind: "none" });
    expect(await scanCheckouts("/")).toEqual([]);
  } finally {
    process.env.HOME = savedHome;
  }
  // A folder that is not home and not its ancestor still answers normally under the same HOME.
  process.env.HOME = home;
  try {
    const state = await readRepoGit({ folder: checkoutsHome, linkedRepos: [] });
    // checkoutsHome holds a checkout named widget directly, so it is itself a work tree root only if
    // it has a .git; it does not, so the scan finds widget.
    expect(state.kind).toBe("checkouts");
  } finally {
    process.env.HOME = savedHome;
  }
}, 30_000);

test("a dotfiles repository rooted at $HOME is ignored: a folder of checkouts under it still shows", async () => {
  const home = join(root, "dotfiles-home");
  await mkdir(home, { recursive: true });
  await fixtureGit(home, "init", "-b", "main");
  await fixtureGit(home, "config", "commit.gpgsign", "false");
  await fixtureGit(home, "config", "user.name", "Fixture Author");
  await fixtureGit(home, "config", "user.email", "author@example.invalid");
  await writeFile(join(home, ".bashrc"), "export X=1\n");
  await fixtureGit(home, "add", ".");
  await fixtureGit(home, "commit", "-m", "dotfiles");
  const folder = join(home, "repos");
  await mkdir(folder, { recursive: true });
  await createWorkTreeFixture(folder, "one");
  const savedHome = process.env.HOME;
  process.env.HOME = home;
  try {
    // rev-parse inside $HOME reports $HOME itself (only because Git falls back to searching upward
    // when no repository is present in the child... here the child has no repo).
    const tree = await workTreeRoot(folder);
    expect(tree.root).toBeNull();
    const state = await readRepoGit({ folder, linkedRepos: [] });
    expect(state.kind).toBe("checkouts");
    if (state.kind !== "checkouts") return;
    // The folder itself has no repository, so its child "one" is found by the scan.
    expect(state.shown.map((c) => c.name)).toEqual(["one"]);
    // The home folder itself is guarded: repo stays null even though git would report it.
    expect(await readRepoGit({ folder: home, linkedRepos: [] })).toEqual({ kind: "none" });
    expect(await workTreeRoot(home)).toEqual({ root: null, gitMissing: false });
  } finally {
    process.env.HOME = savedHome;
  }
}, 30_000);

test("a scan stops after REPO_SCAN.maxVisited directories even with fewer than maxRepos checkouts", async () => {
  expect(REPO_SCAN.maxVisited).toBe(2_000);
  const folder = join(root, "many");
  await mkdir(folder, { recursive: true });
  // 2100 plain folders at depth 1: no checkouts, so the 64-checkout cap is never reached.
  for (let index = 0; index < 2_100; index++)
    await mkdir(join(folder, `d${String(index).padStart(4, "0")}`));
  const found = await discoverCheckouts(folder);
  expect(found).toEqual([]);
  // Put a checkout after the bound in name order: it must not be reached.
  await createWorkTreeFixture(join(folder, "zzz-last"), "late");
  const after = await discoverCheckouts(folder);
  expect(after).toEqual([]);
  // A small folder still finds its checkout.
  const small = await createCheckoutsFixture(root, "small");
  expect((await discoverCheckouts(small.folder)).length).toBeGreaterThan(0);
}, 60_000);
test("the 15 s status cache serves a second read without running git again", async () => {
  const fixture = await createWorkTreeFixture(root, "cached");
  const first = await readRepoGit({ folder: fixture.dir, linkedRepos: [] });
  if (first.kind !== "tree") throw new Error("expected tree");
  // Change the tree; a read inside the TTL still returns the cached snapshot.
  await writeFile(join(fixture.dir, "extra.txt"), "more\n");
  const second = await readRepoGit({ folder: fixture.dir, linkedRepos: [] });
  if (second.kind !== "tree") throw new Error("expected tree");
  expect(second.checkout.files).toBe(first.checkout.files);
  // After the TTL (clear is equivalent to expiry here) the new file shows up.
  clearWorkCache();
  const third = await readRepoGit({ folder: fixture.dir, linkedRepos: [] });
  if (third.kind !== "tree") throw new Error("expected tree");
  expect(third.checkout.files).toBe(first.checkout.files + 1);
});

test("a main repository with three linked worktrees is one entry: a count and the worktrees with work", async () => {
  const fixture = await createWorktreesFixture(root);
  const found = await scanCheckouts(fixture.folder);
  expect(
    found
      .filter((entry) => !entry.linkedTo)
      .map((entry) => entry.name)
      .toSorted(),
  ).toEqual(["main", "solo"]);
  expect(
    found
      .filter((entry) => entry.linkedTo)
      .map((entry) => entry.name)
      .toSorted(),
  ).toEqual(["main-ahead", "main-clean", "main-dirty"]);
  const state = await readRepoGit({ folder: fixture.folder, linkedRepos: [] });
  if (state.kind !== "checkouts") throw new Error("expected checkouts");
  const all = [...state.shown.map((c) => c.name), ...state.others.map((o) => o.name)];
  // No linked worktree is a checkout of its own.
  expect(all.toSorted()).toEqual(["main", "solo"]);
  // The clean main shows because two of its worktrees have work; the busiest first.
  expect(state.shown.map((c) => c.name)).toEqual(["main"]);
  const main = state.shown[0]!;
  expect(main.worktrees).toBe(3);
  // Listed under it: the ones with work first (busiest first), then the rest.
  expect(main.worktreeList).toEqual([
    {
      path: await realpath(fixture.dirty),
      name: "main-dirty",
      branch: "dirty",
      ahead: 0,
      files: 1,
    },
    {
      path: await realpath(fixture.ahead),
      name: "main-ahead",
      branch: "ahead",
      ahead: 1,
      files: 0,
    },
    {
      path: await realpath(fixture.clean),
      name: "main-clean",
      branch: "clean",
      ahead: 0,
      files: 0,
    },
  ]);
  // The standalone repository has no worktree fields at all (an older app sees nothing new).
  expect(state.others).toEqual([
    { path: fixture.standalone, name: "solo", rel: "solo", branch: "main" },
  ]);
});

test("a main repository whose worktrees are all clean stays under others with its count", async () => {
  const folder = join(root, "tidy");
  const main = await createFixtureRepo(folder, "main");
  await addWorktree(main, join(folder, "w1"), "w1");
  await addWorktree(main, join(folder, "w2"), "w2");
  const state = await readRepoGit({ folder, linkedRepos: [] });
  if (state.kind !== "checkouts") throw new Error("expected checkouts");
  expect(state.shown).toEqual([]);
  expect(state.others).toEqual([
    { path: main, name: "main", rel: "main", branch: "main", worktrees: 2 },
  ]);
});

test("a main repository outside the scanned folder stays one grouped row for that repository", async () => {
  const main = await createFixtureRepo(root, "elsewhere", { subject: "Main elsewhere" });
  const folder = join(root, "wts");
  await addWorktree(main, join(folder, "one"), "one");
  const two = await addWorktree(main, join(folder, "two"), "two");
  await writeFile(join(two, "wip.txt"), "wip\n");
  const state = await readRepoGit({ folder, linkedRepos: [] });
  if (state.kind !== "checkouts") throw new Error("expected checkouts");
  expect(state.others).toEqual([]);
  expect(state.shown).toHaveLength(1);
  const row = state.shown[0]!;
  expect(row.name).toBe("elsewhere");
  expect(row.rel).toBe("../elsewhere");
  expect(row.worktrees).toBe(2);
  expect(row.worktreeList?.map((w) => w.name)).toEqual(["two", "one"]);
});

test("the session's own folder being a linked worktree is shown as itself, with its other worktrees", async () => {
  const fixture = await createWorktreesFixture(root);
  const state = await readRepoGit({ folder: fixture.dirty, linkedRepos: [] });
  if (state.kind !== "tree") throw new Error("expected tree");
  expect(state.checkout.path).toBe(await realpath(fixture.dirty));
  expect(state.checkout.name).toBe("main-dirty");
  expect(state.checkout.branch).toBe("dirty");
  expect(state.checkout.files).toBe(1);
  // The main working tree and the two siblings, not itself; the one with work first.
  expect(state.checkout.worktrees).toBe(3);
  const list = state.checkout.worktreeList ?? [];
  expect(list.map((w) => w.name).toSorted()).toEqual(["main", "main-ahead", "main-clean"]);
  expect(list[0]).toMatchObject({ name: "main-ahead", branch: "ahead", ahead: 1, files: 0 });
  expect(list.find((w) => w.name === "main")).toMatchObject({ branch: "main", ahead: 0, files: 0 });
});

test("a session in the main repository lists its linked worktrees under it", async () => {
  const fixture = await createWorktreesFixture(root);
  const state = await readRepoGit({ folder: fixture.main, linkedRepos: [] });
  if (state.kind !== "tree") throw new Error("expected tree");
  expect(state.checkout.worktrees).toBe(3);
  expect(state.checkout.worktreeList?.map((w) => w.name)).toEqual([
    "main-dirty",
    "main-ahead",
    "main-clean",
  ]);
});

test("a repository without other worktrees carries no worktree fields", async () => {
  const fixture = await createWorkTreeFixture(root, "lonely");
  const state = await readRepoGit({ folder: fixture.dir, linkedRepos: [] });
  if (state.kind !== "tree") throw new Error("expected tree");
  expect(state.checkout).not.toHaveProperty("worktrees");
  expect(state.checkout).not.toHaveProperty("worktreeList");
});

test("the worktree list is bounded and keeps the count", async () => {
  const folder = join(root, "crowd");
  const main = await createFixtureRepo(folder, "main");
  for (let index = 0; index < WORKTREE_LIST_MAX + 4; index++)
    await addWorktree(main, join(folder, `w${String(index).padStart(2, "0")}`), `b${index}`);
  await writeFile(join(folder, "w00", "wip.txt"), "wip\n");
  const state = await readRepoGit({ folder: main, linkedRepos: [] });
  if (state.kind !== "tree") throw new Error("expected tree");
  expect(state.checkout.worktrees).toBe(WORKTREE_LIST_MAX + 4);
  expect(state.checkout.worktreeList).toHaveLength(WORKTREE_LIST_MAX);
  // The one with work is in the list even though it is not the most recent.
  expect(state.checkout.worktreeList?.[0]?.name).toBe("w00");
}, 120_000);

test("a submodule's .git file is not a linked worktree: it stays a checkout", async () => {
  const folder = join(root, "subs");
  await mkdir(join(folder, "child"), { recursive: true });
  await writeFile(join(folder, "child", ".git"), "gitdir: ../.git/modules/child\n");
  const found = await discoverCheckouts(folder);
  expect(found.map((entry) => [entry.rel, entry.linkedTo])).toEqual([["child", undefined]]);
});

test("linked worktrees do not count toward the 64 checkouts, and the 64 cap still holds", async () => {
  const folder = join(root, "capped");
  const main = join(root, "main-for-stubs");
  await mkdir(join(main, ".git", "worktrees"), { recursive: true });
  // Sorted first: five linked worktree stubs (their .git is a pointer file) of a main outside the folder.
  for (let index = 0; index < 5; index++) {
    const dir = join(folder, `a-wt${index}`);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, ".git"), `gitdir: ${join(main, ".git", "worktrees", `w${index}`)}\n`);
  }
  for (let index = 0; index < REPO_SCAN.maxRepos + 6; index++) {
    const dir = join(folder, `r${String(index).padStart(3, "0")}`);
    await mkdir(join(dir, ".git"), { recursive: true });
  }
  const found = await discoverCheckouts(folder);
  expect(found.filter((entry) => !entry.linkedTo)).toHaveLength(REPO_SCAN.maxRepos);
  expect(found.filter((entry) => entry.linkedTo)).toHaveLength(5);
});

test("a scan of a folder with many worktrees runs one status per worktree, not a full read", async () => {
  const folder = join(root, "many-wt");
  const main = await createFixtureRepo(folder, "main");
  for (let index = 0; index < 12; index++)
    await addWorktree(main, join(folder, `w${index}`), `b${index}`);
  const state = await readRepoGit({ folder, linkedRepos: [] });
  if (state.kind !== "checkouts") throw new Error("expected checkouts");
  expect(state.shown.length + state.others.length).toBe(1);
  expect(state.others[0]?.worktrees).toBe(12);
}, 60_000);

test("a worktree whose folder is gone (git would prune it) is not listed or counted", async () => {
  const fixture = await createWorktreesFixture(root);
  await rm(fixture.clean, { recursive: true, force: true });
  const state = await readRepoGit({ folder: fixture.main, linkedRepos: [] });
  if (state.kind !== "tree") throw new Error("expected tree");
  expect(state.checkout.worktrees).toBe(2);
  expect(state.checkout.worktreeList?.map((w) => w.name)).toEqual(["main-dirty", "main-ahead"]);
});
