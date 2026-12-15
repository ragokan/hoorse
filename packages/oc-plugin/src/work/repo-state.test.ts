import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { clearWorkCache } from "./cache";
import {
  parseLastCommit,
  parseNumstat,
  parsePorcelainV2,
  readRepoGit,
  workTreeRoot,
} from "./repo-state";
import { scanCheckouts } from "./repo-scan";
import {
  createCheckoutsFixture,
  createPlainFolder,
  createWorkTreeFixture,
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
