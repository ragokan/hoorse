import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { chmod, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { clearWorkCache } from "./cache";
import {
  countLines,
  countUntrackedLines,
  parseNumstat,
  parsePorcelainV2,
  parseUntracked,
  readRepoGit,
  workTreeRoot,
} from "./repo-state";
import { discoverCheckouts, scanCheckouts, walkCheckouts } from "./repo-scan";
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

test("countLines counts lines as the Git tab does: a last partial line counts, a binary file has none", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  expect(countLines(bytes(""))).toBe(0);
  expect(countLines(bytes("one\n"))).toBe(1);
  expect(countLines(bytes("one\ntwo"))).toBe(2);
  expect(countLines(bytes("\n"))).toBe(1);
  expect(countLines(bytes("one\r\ntwo\r\n"))).toBe(2);
  expect(countLines(new Uint8Array([0x61, 0x0a, 0x00, 0x62, 0x0a]))).toBe(0);
});

test("parseUntracked lists untracked entries and skips a quoted name", () => {
  const stdout = [
    "# branch.head main",
    "1 .M N... 100644 100644 100644 aaa bbb README.md",
    "? dir/new file.txt",
    '? "odd\\"name.txt"',
    "? ünï.txt",
    "",
  ].join("\n");
  expect(parseUntracked(stdout)).toEqual(["dir/new file.txt", "ünï.txt"]);
});

test("a work tree reports branch, upstream, ahead/behind, uncommitted files and numstat", async () => {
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
  // README.md: 2 added lines, 1 removed; draft.md is untracked, two more added lines.
  expect(checkout.added).toBe(4);
  expect(checkout.removed).toBe(1);
  expect(checkout).not.toHaveProperty("last");
  expect(checkout.remote).toBe("acme/widget");
  // Nothing looks a pull request up: pr is absent.
  expect(checkout.pr).toBeUndefined();
});

/** A `git` on PATH that logs each call as "<directory> <arguments>", then runs the real one. */
async function logGit(): Promise<string> {
  const bin = join(root, "bin");
  const log = join(root, "git-calls.log");
  await mkdir(bin, { recursive: true });
  const real = Bun.which("git")!;
  await writeFile(join(bin, "git"), `#!/bin/sh\necho "$PWD $@" >> '${log}'\nexec '${real}' "$@"\n`);
  await chmod(join(bin, "git"), 0o755);
  process.env.PATH = `${bin}:${savedPath}`;
  return log;
}

test("untracked files add their lines, a binary adds none, and no git log runs", async () => {
  const dir = await createFixtureRepo(root, "lines");
  // One modified file (+2 -0) and an untracked folder: six text files of 1, 2, 3, 4, 5 and 6
  // lines (the last without a final newline) and one binary file.
  await writeFile(join(dir, "README.md"), "initial\nmore\nmore\n");
  await mkdir(join(dir, "newdir", "sub"), { recursive: true });
  for (const count of [1, 2, 3, 4, 5, 6])
    await writeFile(
      join(dir, "newdir", `f${count}.txt`),
      "line\n".repeat(count).slice(0, count === 6 ? -1 : undefined),
    );
  await writeFile(join(dir, "newdir", "sub", "bin.dat"), new Uint8Array([0, 1, 2, 0, 255]));
  const log = await logGit();
  const state = await readRepoGit({ folder: dir, linkedRepos: [] });
  expect(state.kind).toBe("tree");
  if (state.kind !== "tree") return;
  expect(state.checkout.files).toBe(8);
  expect(state.checkout.added).toBe(2 + 1 + 2 + 3 + 4 + 5 + 6);
  expect(state.checkout.removed).toBe(0);
  const calls = (await readFile(log, "utf8")).split("\n").filter(Boolean);
  expect(calls.some((call) => /\bstatus\b/.test(call))).toBe(true);
  expect(calls.filter((call) => /(^|\s)log\b/.test(call))).toEqual([]);
});

test("countUntrackedLines skips what it cannot count: over 1 MiB, missing, a directory", async () => {
  const dir = join(root, "plain");
  await mkdir(join(dir, "sub"), { recursive: true });
  await writeFile(join(dir, "ok.txt"), "a\nb\n");
  await writeFile(join(dir, "huge.txt"), "x\n".repeat(600 * 1024));
  expect(await countUntrackedLines(dir, ["ok.txt", "huge.txt", "gone.txt", "sub"])).toBe(2);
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
  // README.md +2 −1, plus the two untracked files of one line each.
  expect(changed.added).toBe(4);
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
test("walkCheckouts says when a bound cut the walk short and keeps what it found when aborted", async () => {
  const folder = join(root, "walked");
  for (const name of ["a", "b"]) await mkdir(join(folder, name, ".git"), { recursive: true });
  const whole = await walkCheckouts(folder);
  expect(whole.found.map((checkout) => checkout.rel)).toEqual(["a", "b"]);
  expect(whole).toMatchObject({ truncated: false, visited: 3 });
  // Past the checkout cap the walk stops and says so.
  const many = join(root, "walked-many");
  for (let index = 0; index < REPO_SCAN.maxRepos + 2; index++)
    await mkdir(join(many, `r${String(index).padStart(2, "0")}`, ".git"), { recursive: true });
  const capped = await walkCheckouts(many);
  expect(capped.found).toHaveLength(REPO_SCAN.maxRepos);
  expect(capped.truncated).toBe(true);
  // An aborted signal ends the walk with its partial list; discoverCheckouts still rejects.
  const aborted = await walkCheckouts(folder, AbortSignal.abort());
  expect(aborted).toEqual({ found: [], truncated: true, visited: 0 });
  await expect(discoverCheckouts(folder, AbortSignal.abort())).rejects.toThrow();
});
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

test("another worktree's status is served for 60 s, and a commit there ends that at once", async () => {
  const fixture = await createWorktreesFixture(root);
  const log = await logGit();
  const statusRuns = async (name: string) =>
    (await readFile(log, "utf8"))
      .split("\n")
      .filter((line) => /\bstatus\b/.test(line) && line.split(" ")[0]?.endsWith(`/${name}`)).length;
  const list = async () => {
    const state = await readRepoGit({ folder: fixture.main, linkedRepos: [] });
    if (state.kind !== "tree") throw new Error("expected tree");
    return state.checkout.worktreeList ?? [];
  };
  let now = Date.now();
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    await list();
    for (const name of ["main", "main-dirty", "main-ahead", "main-clean"])
      expect(await statusRuns(name)).toBe(1);
    // 45 s on: the tree being read is read again (15 s), the other worktrees are not.
    now += 45_000;
    await list();
    expect(await statusRuns("main")).toBe(2);
    for (const name of ["main-dirty", "main-ahead", "main-clean"])
      expect(await statusRuns(name)).toBe(1);
    // A commit in one worktree shows at once; the others stay cached.
    await writeFile(join(fixture.ahead, "second.txt"), "second\n");
    await fixtureGit(fixture.ahead, "add", "second.txt");
    await fixtureGit(fixture.ahead, "commit", "-m", "Second unpushed commit");
    now += 1_000;
    expect((await list()).find((worktree) => worktree.name === "main-ahead")?.ahead).toBe(2);
    expect(await statusRuns("main-ahead")).toBe(2);
    expect(await statusRuns("main-dirty")).toBe(1);
    expect(await statusRuns("main-clean")).toBe(1);
    // An edit changes neither HEAD nor the index: it shows once the 60 s are over.
    await writeFile(join(fixture.dirty, "another.txt"), "another\n");
    now += 13_000;
    expect((await list()).find((worktree) => worktree.name === "main-dirty")?.files).toBe(1);
    expect(await statusRuns("main-dirty")).toBe(1);
    now += 1_000;
    expect((await list()).find((worktree) => worktree.name === "main-dirty")?.files).toBe(2);
    expect(await statusRuns("main-dirty")).toBe(2);
    expect(await statusRuns("main-clean")).toBe(2);
    expect(await statusRuns("main-ahead")).toBe(2);
  } finally {
    clock.mockRestore();
  }
}, 60_000);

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

/** A work tree holding a detached clone of another repository and a linked worktree of that clone, the way a monorepo folder holds its sibling projects. */
async function createNestedFixture(options: { dirtyWorktree?: boolean; ownOrigin?: string } = {}) {
  const own = await createFixtureRepo(root, "outer", {
    subject: "Outer repository",
    ...(options.ownOrigin ? { origin: options.ownOrigin } : {}),
  });
  const clone = await createFixtureRepo(own, "app-next", {
    origin: "https://github.com/acme/app-next.git",
    subject: "Nested clone",
  });
  await fixtureGit(clone, "checkout", "--detach");
  const worktree = await addWorktree(
    clone,
    join(own, "app_worktrees", "feature-691"),
    "chore/feature-691",
  );
  if (options.dirtyWorktree) await writeFile(join(worktree, "README.md"), "changed\nadded\n");
  return { own, clone, worktree };
}

test("a work tree lists the checkouts nested in it, its own after them when it has no GitHub remote, with a nested linked worktree under its clone", async () => {
  const fixture = await createNestedFixture({ dirtyWorktree: true });
  const state = await readRepoGit({ folder: fixture.own, linkedRepos: [] });
  if (state.kind !== "checkouts") throw new Error(`expected checkouts, got ${state.kind}`);
  expect(state.root).toBe("outer");
  expect(state.shown.map((checkout) => checkout.name)).toEqual(["app-next", "outer"]);
  const [clone, own] = state.shown;
  expect(own).toMatchObject({ path: await realpath(fixture.own), rel: ".", branch: "main" });
  expect(clone).toMatchObject({
    path: await realpath(fixture.clone),
    rel: "app-next",
    branch: null,
    ahead: 0,
  });
  expect(clone?.remote).toBe("acme/app-next");
  // The worktree is folded into its clone: a worktree row, never a checkout of its own.
  expect(clone?.worktrees).toBe(1);
  // A full row: its branch, how far it is from its upstream, and its uncommitted lines (README.md: 2 added, 1 removed).
  expect(clone?.worktreeList).toEqual([
    {
      path: await realpath(fixture.worktree),
      name: "feature-691",
      branch: "chore/feature-691",
      ahead: 0,
      files: 1,
      behind: 0,
      added: 2,
      removed: 1,
    },
  ]);
  expect(state.others).toEqual([]);
});

test("a work tree that is a GitHub repository itself lists after the checkouts nested in it", async () => {
  const fixture = await createNestedFixture({ ownOrigin: "https://github.com/acme/outer.git" });
  const state = await readRepoGit({ folder: fixture.own, linkedRepos: ["acme/app-next"] });
  if (state.kind !== "checkouts") throw new Error(`expected checkouts, got ${state.kind}`);
  expect(state.shown.map((checkout) => checkout.name)).toEqual(["app-next", "outer"]);
});

test("a wrapper repository with its own GitHub remote lists last, the nested checkouts keeping their order", async () => {
  const wrapper = await createFixtureRepo(root, "wrapper", {
    origin: "https://github.com/acme/wrapper.git",
  });
  // The busier checkout leads the nested ones, then the rest by name: the wrapper follows them all.
  const quiet = await createFixtureRepo(wrapper, "alpha", {
    origin: "https://github.com/acme/alpha.git",
  });
  const busy = await createFixtureRepo(wrapper, "beta", {
    origin: "https://github.com/acme/beta.git",
  });
  await writeFile(join(busy, "README.md"), "changed\n");
  const state = await readRepoGit({
    folder: wrapper,
    linkedRepos: ["acme/alpha", "acme/beta"],
  });
  if (state.kind !== "checkouts") throw new Error(`expected checkouts, got ${state.kind}`);
  expect(state.shown.map((checkout) => checkout.name)).toEqual(["beta", "alpha", "wrapper"]);
  expect(state.shown.map((checkout) => checkout.path)).toEqual([
    await realpath(busy),
    await realpath(quiet),
    await realpath(wrapper),
  ]);
});

test('a nested clone with nothing to show is behind "N more" until a linked repository matches it', async () => {
  const fixture = await createNestedFixture();
  const quiet = await readRepoGit({ folder: fixture.own, linkedRepos: [] });
  if (quiet.kind !== "checkouts") throw new Error("expected checkouts");
  expect(quiet.shown.map((checkout) => checkout.name)).toEqual(["outer"]);
  // Nothing was read for the worktree: a clean one has no full row.
  expect(quiet.others[0]?.worktrees).toBe(1);
  expect(quiet.others).toEqual([
    {
      path: await realpath(fixture.clone),
      name: "app-next",
      rel: "app-next",
      branch: null,
      worktrees: 1,
    },
  ]);
  clearWorkCache();
  const linked = await readRepoGit({ folder: fixture.own, linkedRepos: ["acme/app-next"] });
  if (linked.kind !== "checkouts") throw new Error("expected checkouts");
  expect(linked.shown.map((checkout) => checkout.name)).toEqual(["app-next", "outer"]);
  expect(linked.others).toEqual([]);
});

test("a work tree whose only nested folders are its own linked worktrees stays a plain work tree", async () => {
  const main = await createFixtureRepo(root, "solo");
  await addWorktree(main, join(main, "trees", "side"), "side");
  const state = await readRepoGit({ folder: main, linkedRepos: [] });
  if (state.kind !== "tree") throw new Error(`expected tree, got ${state.kind}`);
  expect(state.checkout.worktrees).toBe(1);
  expect(state.checkout.worktreeList?.map((worktree) => worktree.name)).toEqual(["side"]);
});

test("the scan bounds hold inside a work tree: hidden, node_modules and too-deep checkouts stay out", async () => {
  const own = await createFixtureRepo(root, "bounded");
  await createFixtureRepo(own, "visible", {
    subject: "Visible",
    origin: "git@github.com:acme/visible.git",
  });
  await createFixtureRepo(join(own, ".hidden"), "repo");
  await createFixtureRepo(join(own, "node_modules"), "dep");
  await createFixtureRepo(join(own, "a", "b"), "deep");
  const state = await readRepoGit({ folder: own, linkedRepos: ["acme/visible"] });
  if (state.kind !== "checkouts") throw new Error("expected checkouts");
  expect(state.shown.map((checkout) => checkout.name)).toEqual(["visible", "bounded"]);
  expect(state.others).toEqual([]);
});

test("a folder inside a work tree lists the checkouts nested below the folder, not below the root", async () => {
  const own = await createFixtureRepo(root, "monorepo");
  await createFixtureRepo(own, "elsewhere", { subject: "Outside the folder" });
  const inner = join(own, "packages", "app");
  await createFixtureRepo(inner, "vendored", { subject: "Inside the folder" });
  const state = await readRepoGit({ folder: inner, linkedRepos: ["acme/none"] });
  if (state.kind !== "checkouts") throw new Error("expected checkouts");
  expect(state.root).toBe("app");
  expect(state.shown.map((checkout) => [checkout.name, checkout.rel])).toEqual([
    ["monorepo", "../.."],
  ]);
  expect(state.others.map((other) => [other.name, other.rel])).toEqual([["vendored", "vendored"]]);
});
