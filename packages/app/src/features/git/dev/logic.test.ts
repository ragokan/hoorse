// Pure logic of the Changes tab: patch parsing into unified/split rows, the whitespace filter,
// status grouping and tree rows, the repository totals (uncommitted + commits ahead) and the
// repository switcher ordering. No UI, no fixture Core.
//   nsh test src/features/git/dev/logic.test.ts
import { expect, test } from "nsh/test";
import type { GitCommit, GitFileStatus } from "@hoorse/protocol/git";
import { parsePatch, splitDisplayRows, unifiedDisplayRows } from "../logic/diff";
import { hideWhitespace } from "../logic/whitespace";
import { groupFiles, treeFileRows, uncommittedTotals } from "../logic/files";
import { pickStatusReads } from "../logic/pill";
import { aheadTotals, pickInitialRepo, repoBranchTotals, sumBranchTotals } from "../logic/repos";

const PATCH = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,4 +1,5 @@ function a() {",
  " one",
  "-two",
  "-three",
  "+TWO",
  "+THREE",
  "+four",
  " five",
  "\\ No newline at end of file",
].join("\n");

function file(partial: Partial<GitFileStatus> & { path: string }): GitFileStatus {
  return {
    index: ".",
    worktree: "M",
    untracked: false,
    staged: false,
    additions: 0,
    deletions: 0,
    stagedAdditions: 0,
    stagedDeletions: 0,
    ...partial,
  } as GitFileStatus;
}

test("parsePatch: hunks, old/new line numbers, section text and the no-newline note", () => {
  const parsed = parsePatch(PATCH);
  expect(parsed.hunks).toHaveLength(1);
  const hunk = parsed.hunks[0]!;
  expect(hunk.header).toBe("@@ -1,4 +1,5 @@ function a() {");
  expect(hunk.section).toBe("function a() {");
  expect(parsed.additions).toBe(3);
  expect(parsed.deletions).toBe(2);
  expect(hunk.rows.map((row) => [row.kind, row.oldLine, row.newLine, row.text])).toEqual([
    ["context", 1, 1, "one"],
    ["del", 2, null, "two"],
    ["del", 3, null, "three"],
    ["add", null, 2, "TWO"],
    ["add", null, 3, "THREE"],
    ["add", null, 4, "four"],
    ["context", 4, 5, "five"],
    ["note", null, null, "No newline at end of file"],
  ]);
});

test("parsePatch: multiple hunks and an empty patch", () => {
  expect(parsePatch("").hunks).toEqual([]);
  const two = parsePatch("@@ -1 +1 @@\n-a\n+b\n@@ -10,2 +10,2 @@\n c\n-d\n+e");
  expect(two.hunks).toHaveLength(2);
  expect(two.hunks[1]!.rows.map((row) => row.kind)).toEqual(["context", "del", "add"]);
});

test("unifiedDisplayRows: hunk header then its lines with stable keys; splitDisplayRows pairs deletions and additions", () => {
  const parsed = parsePatch(PATCH);
  const unified = unifiedDisplayRows(parsed);
  expect(unified.map((row) => row.kind)).toEqual(["hunk", "line", "line", "line", "line", "line", "line", "line", "line"]);
  expect(new Set(unified.map((row) => row.key)).size).toBe(unified.length);
  const split = splitDisplayRows(parsed);
  const pairs = split.filter((row) => row.kind === "split") as Extract<(typeof split)[number], { kind: "split" }>[];
  // 5 pairs: context one; two deletions paired with TWO/THREE; four alone (no old side); context five.
  expect(pairs.map((pair) => [pair.old?.text ?? null, pair.new?.text ?? null])).toEqual([
    ["one", "one"],
    ["two", "TWO"],
    ["three", "THREE"],
    [null, "four"],
    ["five", "five"],
  ]);
  expect(split[0]!.kind).toBe("hunk");
});

test("hideWhitespace: a line that only differs in whitespace is not shown as a change", () => {
  // A hunk whose only difference is whitespace is dropped entirely.
  const onlyWhitespace = hideWhitespace(parsePatch("@@ -1,3 +1,3 @@\n a\n-  return   x;\n+ return x;\n b"));
  expect(onlyWhitespace.hunks).toEqual([]);
  // In a hunk with a real change too, the whitespace-only pair disappears and the real pair stays.
  const mixed = hideWhitespace(parsePatch("@@ -1,4 +1,4 @@\n a\n-  return   x;\n+ return x;\n-old\n+new"));
  expect(mixed.hunks).toHaveLength(1);
  expect(mixed.hunks[0]!.rows.map((row) => [row.kind, row.text])).toEqual([
    ["context", "a"],
    ["del", "old"],
    ["add", "new"],
  ]);
});

test("groupFiles: Staged, Changes, Untracked with counts and stable per-section letters", () => {
  const files: GitFileStatus[] = [
    file({ path: "src/b.ts", index: "M", worktree: "M", staged: true, additions: 2, deletions: 1, stagedAdditions: 5, stagedDeletions: 2 }),
    file({ path: "src/a.ts", worktree: "M", additions: 1, deletions: 0 }),
    file({ path: "new.txt", worktree: "?", untracked: true, additions: 3, deletions: 0 }),
    file({ path: "del.ts", index: "D", worktree: ".", staged: true, stagedAdditions: 0, stagedDeletions: 4 }),
  ];
  const groups = groupFiles(files);
  expect(groups.map((g) => [g.section, g.files.map((f) => f.path)])).toEqual([
    ["staged", ["del.ts", "src/b.ts"]],
    ["unstaged", ["src/a.ts", "src/b.ts"]],
    ["untracked", ["new.txt"]],
  ]);
  expect(groups[0]!.files.find((f) => f.path === "src/b.ts")).toMatchObject({ letter: "M", additions: 5, deletions: 2, staged: true });
  expect(groups[1]!.files.find((f) => f.path === "src/b.ts")).toMatchObject({ letter: "M", additions: 2, deletions: 1, staged: false });
  expect(groups[2]!.files[0]).toMatchObject({ letter: "?", statusLabel: "Untracked", untracked: true });
  // Totals: staged + unstaged (a file staged and modified again counts in both sections) + untracked.
  expect(uncommittedTotals(files)).toEqual({ additions: 5 + 2 + 1 + 3, deletions: 2 + 1 + 0 + 4, count: 4 });
});

test("treeFileRows: folders first, collapsed unless expanded, depth counted below the header", () => {
  const groups = groupFiles([
    file({ path: "src/deep/x.ts", worktree: "M", additions: 1 }),
    file({ path: "src/a.ts", worktree: "M", additions: 1 }),
    file({ path: "z.txt", worktree: "M", additions: 1 }),
  ]);
  const collapsed = treeFileRows(groups, new Set());
  expect(collapsed.map((row) => [row.kind, row.name, row.depth])).toEqual([
    ["header", "Changes", 0],
    ["dir", "src", 1],
    ["file", "z.txt", 1],
  ]);
  const expanded = treeFileRows(groups, new Set(["unstaged:dir:src", "unstaged:dir:src/deep"]));
  expect(expanded.map((row) => [row.kind, row.path, row.depth])).toEqual([
    ["header", "", 0],
    ["dir", "src", 1],
    ["dir", "src/deep", 2],
    ["file", "src/deep/x.ts", 3],
    ["file", "src/a.ts", 2],
    ["file", "z.txt", 1],
  ]);
  // Keys are unique per row.
  expect(new Set(expanded.map((row) => row.key)).size).toBe(expanded.length);
});

test("repo totals: uncommitted + commits ahead of base, each part labelled, and summed across repositories", () => {
  const commits: GitCommit[] = [
    { sha: "aaa", shortSha: "aaa", subject: "one", authorName: "A", authorDate: "", isOnRemote: false, files: [{ path: "a", status: "modified", additions: 5, deletions: 1, patch: "", tooLarge: false }] },
    { sha: "bbb", shortSha: "bbb", subject: "two", authorName: "A", authorDate: "", isOnRemote: false, files: [{ path: "b", status: "added", additions: 2, deletions: 0, patch: "", tooLarge: false }] },
  ];
  expect(aheadTotals(commits)).toEqual({ additions: 7, deletions: 1 });
  const totals = repoBranchTotals({
    files: [file({ path: "x", worktree: "M", additions: 3, deletions: 2 })],
    commits,
    baseRef: "main",
  });
  expect(totals.uncommitted).toEqual({ files: 1, additions: 3, deletions: 2 });
  expect(totals.ahead).toEqual({ commits: 2, baseRef: "main", additions: 7, deletions: 1 });
  expect(totals.total).toEqual({ additions: 10, deletions: 3 });
  expect(sumBranchTotals([totals.total, { additions: 1, deletions: 4 }])).toEqual({ additions: 11, deletions: 7 });
  expect(sumBranchTotals([])).toEqual({ additions: 0, deletions: 0 });
});

test("pickInitialRepo: own repo with changes, else first with changes, else own, else first", () => {
  const repo = (root: string, changed: number, containing?: boolean) => ({ root, changed, ...(containing ? { containing: true } : {}) });
  expect(pickInitialRepo([])).toBeUndefined();
  expect(pickInitialRepo([repo("c", 0, true), repo("a", 2), repo("b", 1)])?.root).toBe("a");
  expect(pickInitialRepo([repo("c", 1, true), repo("a", 2)])?.root).toBe("c");
  expect(pickInitialRepo([repo("c", 0, true), repo("a", 0), repo("b", 0)])?.root).toBe("c");
  expect(pickInitialRepo([repo("a", 0), repo("b", 0)])?.root).toBe("a");
});

test("pickStatusReads: every dirty repository, then a rotating slice of the clean ones, within the sweep cap", () => {
  const roots = Array.from({ length: 30 }, (_, index) => "r" + index);
  const dirty = new Set(["r2", "r11", "r29"]);
  const first = pickStatusReads(roots, dirty, 0);
  expect(first.reads.slice(0, 3)).toEqual(["r2", "r11", "r29"]);
  expect(first.reads.length).toBe(9);
  expect(new Set(first.reads).size).toBe(9);
  // Clean repositories are visited in turn: 27 of them are all checked within ceil(27 / 6) = 5 sweeps.
  const seen = new Set<string>();
  let cursor = 0;
  for (let sweep = 0; sweep < 5; sweep += 1) {
    const picked = pickStatusReads(roots, dirty, cursor);
    cursor = picked.cursor;
    for (const root of picked.reads) seen.add(root);
  }
  expect(seen.size).toBe(30);
  // More dirty repositories than the sweep allows: the cap holds and no clean one is read.
  const many = new Set(roots.slice(0, 20));
  const capped = pickStatusReads(roots, many, 0);
  expect(capped.reads.length).toBe(16);
  expect(capped.reads.every((root) => many.has(root))).toBe(true);
  // Nothing clean to rotate through, and an empty folder.
  expect(pickStatusReads(["a"], new Set(["a"]), 7)).toEqual({ reads: ["a"], cursor: 0 });
  expect(pickStatusReads([], new Set(), 0)).toEqual({ reads: [], cursor: 0 });
});
