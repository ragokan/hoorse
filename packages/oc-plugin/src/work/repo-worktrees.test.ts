import { expect, test } from "bun:test";
import { groupWorktrees, mainName, parseWorktreePointer } from "./repo-worktrees";
import type { ScannedCheckout } from "./repo-scan";

test("a linked worktree's .git file names its main repository", () => {
  expect(parseWorktreePointer("/c/wt/a", "gitdir: /c/main/.git/worktrees/a\n")).toEqual({
    root: "/c/main",
    bare: false,
  });
  // A relative pointer (worktree.useRelativePaths) resolves against the worktree folder.
  expect(parseWorktreePointer("/c/wt/a", "gitdir: ../../main/.git/worktrees/a\n")).toEqual({
    root: "/c/main",
    bare: false,
  });
  // A bare main repository has no working tree: its common directory stands for it.
  expect(parseWorktreePointer("/c/wt/a", "gitdir: /c/repo.git/worktrees/a\n")).toEqual({
    root: "/c/repo.git",
    bare: true,
  });
});

test("a submodule's or a damaged .git file is not a linked worktree", () => {
  expect(parseWorktreePointer("/c/sub", "gitdir: ../.git/modules/sub\n")).toBeNull();
  expect(parseWorktreePointer("/c/x", "not a pointer")).toBeNull();
  expect(parseWorktreePointer("/c/x", "")).toBeNull();
});

test("worktrees group under the scanned main repository or, when it is elsewhere, by its root", () => {
  const entry = (path: string, linkedTo?: ScannedCheckout["linkedTo"]): ScannedCheckout => ({
    path,
    name: path.split("/").at(-1)!,
    rel: path.slice("/c/".length),
    ...(linkedTo ? { linkedTo } : {}),
  });
  const scanned = [
    entry("/c/main"),
    entry("/c/solo"),
    entry("/c/w1", { root: "/real/c/main", bare: false }),
    entry("/c/w2", { root: "/real/c/main", bare: false }),
    entry("/c/x1", { root: "/elsewhere/other", bare: false }),
  ];
  const groups = groupWorktrees(scanned, (path) => `/real${path}`);
  expect([...groups.inside.keys()]).toEqual(["/c/main"]);
  expect(groups.inside.get("/c/main")?.map((e) => e.name)).toEqual(["w1", "w2"]);
  expect([...groups.outside.keys()]).toEqual(["/elsewhere/other"]);
  expect(groups.outside.get("/elsewhere/other")?.worktrees.map((e) => e.name)).toEqual(["x1"]);
});

test("a bare repository loses its .git suffix in its name", () => {
  expect(mainName({ root: "/c/repo.git", bare: true })).toBe("repo");
  expect(mainName({ root: "/c/main", bare: false })).toBe("main");
});
