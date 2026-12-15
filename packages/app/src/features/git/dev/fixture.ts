// Two fixture repositories for Track C's dev entry and tests. Both are synthetic: aurora is the
// session folder itself (with staged and untracked changes, ahead/behind, branches and commits);
// harbor-api stands in for a nested repository (on release, no upstream, only a modified file).
import type { FakeRepo } from "../../../core/fixtures";
import { FOLDERS, fakeVcsFile } from "../../../core/fixtures";

export const AU = FOLDERS.aurora;
export const HARBOR = FOLDERS.harbor;

const COMMIT_TIME = "2026-12-14T10:30:00.000Z";

export function seedRepos(repo: (directory: string) => FakeRepo): void {
  const aurora = repo(AU);
  aurora.branch = { current: "main", default: "main" };
  aurora.staged = ["src/dispatch/backoff.ts"];
  aurora.upstream = "origin/main";
  aurora.ahead = 2;
  aurora.behind = 1;
  aurora.branches = ["feature/retry", "fix/timeout"];
  aurora.commits = [
    {
      sha: "a1b2c3d4e5f6",
      shortSha: "a1b2c3d",
      subject: "Add jittered retry backoff",
      authorName: "Rin Okafor",
      authorDate: COMMIT_TIME,
      isOnRemote: false,
      files: [fakeVcsFile("src/dispatch/backoff.ts", "modified", "@@ -1,3 +1,4 @@\n export function backoff(attempt: number): number {\n-  return Math.min(30_000, 2 ** attempt * 100);\n+  const base = Math.min(30_000, 2 ** attempt * 100);\n+  return Math.round(Math.random() * base);\n }")],
    },
    {
      sha: "b2c3d4e5f6a7",
      shortSha: "b2c3d4e",
      subject: "Add jitter test",
      authorName: "Rin Okafor",
      authorDate: COMMIT_TIME,
      isOnRemote: true,
      files: [fakeVcsFile("test/jitter.test.ts", "added", "@@ -0,0 +1,4 @@\n+import { test } from \"vitest\";\n+test(\"jitter\", () => {});")],
    },
  ];

  const harbor = repo(HARBOR);
  harbor.branch = { current: "release", default: "main" };
  harbor.staged = [];
  harbor.working = [fakeVcsFile("README.md", "modified", "@@ -1,1 +1,2 @@\n # harbor-api\n+Updated readme.\n")];
  harbor.branches = ["main"];
  harbor.upstream = null;
  harbor.ahead = 0;
  harbor.behind = 0;
  harbor.commits = [
    {
      sha: "c3d4e5f6a7b8",
      shortSha: "c3d4e5f",
      subject: "Prepare release notes",
      authorName: "Mira Sato",
      authorDate: COMMIT_TIME,
      isOnRemote: false,
      files: [fakeVcsFile("README.md", "modified", "@@ -1,1 +1,2 @@\n # harbor-api\n+Updated readme.\n")],
    },
  ];
}
