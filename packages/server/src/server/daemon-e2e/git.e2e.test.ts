import { describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, mkdir, realpath, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRecord } from "hoorse-oc-plugin/src/shared/record.js";
import { waitFor } from "../../../../../test-utils/bun.js";
import { git, gitDaemonHarness } from "../test-utils/git-daemon.js";
import type { GitOutboundMessage } from "@hoorse/protocol/git-messages";

const { roots, connect, ask } = gitDaemonHarness();

/** A temp repository on `main` with one committed file and a synthetic remote. */
async function makeRepo(): Promise<{ root: string; remote: string; baseSha: string }> {
  const parent = await mkdtemp(join(tmpdir(), "hoorse-git-e2e-"));
  roots.push(parent);
  const root = join(parent, "work");
  await mkdir(root);
  await git(root, ["init", "-q", "-b", "main"]);
  await writeFile(join(root, "hello.txt"), "one\ntwo\n");
  await git(root, ["add", "hello.txt"]);
  await git(root, ["commit", "-q", "-m", "initial commit"]);
  const baseSha = (await git(root, ["rev-parse", "HEAD"])).trim();
  const remote = join(parent, "remote.git");
  await git(parent, ["init", "-q", "--bare", "-b", "main", remote]);
  await git(root, ["remote", "add", "origin", remote]);
  await git(root, ["push", "-q", "-u", "origin", "main"]);
  return { root, remote, baseSha };
}

/** The git processes `Bun.spawn` started in `cwd`, from a spy's calls. */
function gitProcesses(calls: readonly unknown[][], cwd: string): number {
  return calls.filter(
    ([command, options]) =>
      Array.isArray(command) && command[0] === "git" && isRecord(options) && options.cwd === cwd,
  ).length;
}

/** A `git fast-import` commit on trunk that adds 12,000 empty files with long names. */
function largeCommit(n: number): string {
  const folder = "d".repeat(200);
  const files: string[] = [];
  for (let i = 0; i < 12_000; i += 1) {
    files.push(`M 100644 inline ${folder}/${n}-${String(i).padStart(5, "0")}\ndata 0`);
  }
  const head = `commit refs/heads/trunk\ncommitter a <a@example.invalid> 17800000${n}0 +0000`;
  return `${head}\ndata 8\ncommit ${n}\n${files.join("\n")}\n`;
}

describe("git daemon RPCs", () => {
  test("status, diff, stage, unstage, discard and commit in a real repository", async () => {
    const { root } = await makeRepo();
    await connect();

    // Clean after commit: no files, branch main, upstream origin/main, ahead 0.
    const clean = await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
      type: "git.status.request",
      requestId: "s0",
      directory: root,
    });
    expect(clean.payload).toMatchObject({
      isRepo: true,
      head: (await git(root, ["rev-parse", "HEAD"])).trim(),
      branch: "main",
      detached: false,
      upstream: "origin/main",
      ahead: 0,
      behind: 0,
      operation: null,
      files: [],
    });

    // Modify a tracked file and add an untracked one.
    await writeFile(join(root, "hello.txt"), "one\nTWO\n");
    await writeFile(join(root, "new file.txt"), "added\n");
    const dirty = await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
      type: "git.status.request",
      requestId: "s1",
      directory: root,
    });
    expect(dirty.payload.branch).toBe("main");
    const tracked = dirty.payload.files!.find((file) => file.path === "hello.txt")!;
    expect(tracked).toMatchObject({ index: ".", worktree: "M", staged: false, untracked: false });
    const added = dirty.payload.files!.find((file) => file.path === "new file.txt")!;
    expect(added).toMatchObject({
      index: "?",
      worktree: "?",
      staged: false,
      untracked: true,
      additions: 1,
      deletions: 0,
    });

    // Unstaged worktree diff for the tracked file.
    const diff = await ask<Extract<GitOutboundMessage, { type: "git.diff.response" }>>({
      type: "git.diff.request",
      requestId: "d1",
      directory: root,
      path: "hello.txt",
      staged: false,
    });
    expect(diff.payload.error).toBeNull();
    expect(diff.payload.file).toMatchObject({
      path: "hello.txt",
      status: "modified",
      additions: 1,
      deletions: 1,
      tooLarge: false,
    });
    expect(diff.payload.file!.patch).toContain("-two");
    expect(diff.payload.file!.patch).toContain("+TWO");

    // Untracked file has a synthetic new-file patch; staged diff of it is empty.
    const untrackedDiff = await ask<Extract<GitOutboundMessage, { type: "git.diff.response" }>>({
      type: "git.diff.request",
      requestId: "d2",
      directory: root,
      path: "new file.txt",
      staged: false,
    });
    expect(untrackedDiff.payload.file).toMatchObject({
      path: "new file.txt",
      status: "untracked",
      additions: 1,
    });
    expect(untrackedDiff.payload.file!.patch).toContain("+added");

    // Stage the modified file: status flips to staged and the cached diff appears.
    const staged = await ask<Extract<GitOutboundMessage, { type: "git.stage.response" }>>({
      type: "git.stage.request",
      requestId: "st1",
      directory: root,
      paths: ["hello.txt"],
    });
    expect(staged.payload.error).toBeNull();
    const afterStage = await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
      type: "git.status.request",
      requestId: "s2",
      directory: root,
    });
    expect(afterStage.payload.files!.find((file) => file.path === "hello.txt")).toMatchObject({
      index: "M",
      worktree: ".",
      staged: true,
      stagedAdditions: 1,
      stagedDeletions: 1,
    });
    const stagedDiff = await ask<Extract<GitOutboundMessage, { type: "git.diff.response" }>>({
      type: "git.diff.request",
      requestId: "d3",
      directory: root,
      path: "hello.txt",
      staged: true,
    });
    expect(stagedDiff.payload.file!.patch).toContain("+TWO");

    // Commit only the staged file: the untracked one stays.
    const commit = await ask<Extract<GitOutboundMessage, { type: "git.commit.response" }>>({
      type: "git.commit.request",
      requestId: "c1",
      directory: root,
      message: "change two",
    });
    expect(commit.payload.error).toBeNull();
    expect(commit.payload.sha).toMatch(/^[0-9a-f]{40}$/);
    const afterCommit = await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
      type: "git.status.request",
      requestId: "s3",
      directory: root,
    });
    expect(afterCommit.payload.files!.map((file) => file.path)).toEqual(["new file.txt"]);
    expect(afterCommit.payload.ahead).toBe(1);

    // Empty message is refused with an error field (not an rpc_error).
    const emptyCommit = await ask<Extract<GitOutboundMessage, { type: "git.commit.response" }>>({
      type: "git.commit.request",
      requestId: "c2",
      directory: root,
      message: "   ",
    });
    expect(emptyCommit.payload.error).toBe("A commit message is required.");

    // Discard the untracked file requires untracked: true; without it the file stays.
    const refusedDiscard = await ask<Extract<GitOutboundMessage, { type: "git.discard.response" }>>(
      {
        type: "git.discard.request",
        requestId: "x1",
        directory: root,
        paths: ["new file.txt"],
      },
    );
    expect(refusedDiscard.payload.error).toContain("untracked");
    expect(
      (
        await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
          type: "git.status.request",
          requestId: "s4",
          directory: root,
        })
      ).payload.files!.length,
    ).toBe(1);
    const discarded = await ask<Extract<GitOutboundMessage, { type: "git.discard.response" }>>({
      type: "git.discard.request",
      requestId: "x2",
      directory: root,
      paths: ["new file.txt"],
      untracked: true,
    });
    expect(discarded.payload.error).toBeNull();

    // Discard a staged+worktree change restores the file to HEAD.
    await writeFile(join(root, "hello.txt"), "three\n");
    await ask<Extract<GitOutboundMessage, { type: "git.stage.response" }>>({
      type: "git.stage.request",
      requestId: "st2",
      directory: root,
      paths: ["hello.txt"],
    });
    const stagedThenDiscarded = await ask<
      Extract<GitOutboundMessage, { type: "git.discard.response" }>
    >({
      type: "git.discard.request",
      requestId: "x3",
      directory: root,
      paths: ["hello.txt"],
      staged: true,
    });
    expect(stagedThenDiscarded.payload.error).toBeNull();
    expect(await Bun.file(join(root, "hello.txt")).text()).toBe("one\nTWO\n");

    // Path traversal and empty path lists are refused.
    const traversal = await ask<Extract<GitOutboundMessage, { type: "git.discard.response" }>>({
      type: "git.discard.request",
      requestId: "x4",
      directory: root,
      paths: ["../outside.txt"],
      untracked: true,
    });
    expect(traversal.payload.error).toContain("outside the repository");
    const empty = await ask<Extract<GitOutboundMessage, { type: "git.stage.response" }>>({
      type: "git.stage.request",
      requestId: "st3",
      directory: root,
      paths: [],
    });
    expect(empty.payload.error).toContain("No paths");
  });

  test("stage all and unstage change only the index, also before the first commit", async () => {
    type Status = Extract<GitOutboundMessage, { type: "git.status.response" }>;
    type Done = Extract<
      GitOutboundMessage,
      { type: "git.stage.response" | "git.unstage.response" }
    >;
    const staged = async (directory: string) =>
      (
        await ask<Status>({ type: "git.status.request", requestId: crypto.randomUUID(), directory })
      ).payload
        .files!.filter((file) => file.staged)
        .map((file) => file.path)
        .sort();
    const change = async (
      type: "git.stage.request" | "git.unstage.request",
      directory: string,
      input: { paths?: string[]; all?: boolean },
    ) => {
      const done = await ask<Done>({ type, requestId: crypto.randomUUID(), directory, ...input });
      expect(done.payload.error).toBeNull();
    };

    // With a HEAD: unstaging one path leaves the other staged, and the files keep their content.
    const { root } = await makeRepo();
    await connect();
    await writeFile(join(root, "hello.txt"), "one\nTWO\n");
    await writeFile(join(root, "new.txt"), "added\n");
    await change("git.stage.request", root, { all: true });
    expect(await staged(root)).toEqual(["hello.txt", "new.txt"]);
    await change("git.unstage.request", root, { paths: ["hello.txt"] });
    expect(await staged(root)).toEqual(["new.txt"]);
    await change("git.unstage.request", root, { all: true });
    expect(await staged(root)).toEqual([]);
    expect(await Bun.file(join(root, "hello.txt")).text()).toBe("one\nTWO\n");
    expect(await Bun.file(join(root, "new.txt")).text()).toBe("added\n");

    // Without one, git reset has no commit to reset to; the index is still emptied.
    const fresh = join(root, "..", "fresh");
    await mkdir(fresh);
    await git(fresh, ["init", "-q", "-b", "main"]);
    await writeFile(join(fresh, "a.txt"), "a\n");
    await writeFile(join(fresh, "b.txt"), "b\n");
    await change("git.stage.request", fresh, { paths: ["a.txt"] });
    expect(await staged(fresh)).toEqual(["a.txt"]);
    await change("git.unstage.request", fresh, { paths: ["a.txt"] });
    expect(await staged(fresh)).toEqual([]);
    await change("git.stage.request", fresh, { all: true });
    expect(await staged(fresh)).toEqual(["a.txt", "b.txt"]);
    await change("git.unstage.request", fresh, { all: true });
    expect(await staged(fresh)).toEqual([]);
    expect(await Bun.file(join(fresh, "a.txt")).text()).toBe("a\n");

    // The first commit takes what is staged and leaves the rest untracked.
    await change("git.stage.request", fresh, { paths: ["a.txt"] });
    const first = await ask<Extract<GitOutboundMessage, { type: "git.commit.response" }>>({
      type: "git.commit.request",
      requestId: "first",
      directory: fresh,
      message: "first commit",
    });
    expect(first.payload.error).toBeNull();
    expect(first.payload.sha).toBe((await git(fresh, ["rev-parse", "HEAD"])).trim());
    expect(await git(fresh, ["ls-tree", "-r", "--name-only", "HEAD"])).toBe("a.txt\n");
  });

  test("branches, commits, commit diff, checkout, stash and sync against a temp remote", async () => {
    const { root } = await makeRepo();
    await connect();

    // One commit ahead of main: commit a change so history has a commit ahead of the base branch.
    await writeFile(join(root, "hello.txt"), "one\ntwo\nthree\n");
    await git(root, ["commit", "-q", "-am", "third line"]);
    const headSha = (await git(root, ["rev-parse", "HEAD"])).trim();

    const branches = await ask<Extract<GitOutboundMessage, { type: "git.branches.response" }>>({
      type: "git.branches.request",
      requestId: "b1",
      directory: root,
    });
    expect(branches.payload.current).toBe("main");
    expect(branches.payload.branches!.map((branch) => branch.name)).toEqual(["main"]);
    expect(branches.payload.branches![0]).toMatchObject({
      name: "main",
      current: true,
      upstream: "origin/main",
    });

    const commits = await ask<Extract<GitOutboundMessage, { type: "git.commits.response" }>>({
      type: "git.commits.request",
      requestId: "h1",
      directory: root,
    });
    expect(commits.payload.baseRef).toBe("origin/main");
    expect(commits.payload.commits!.map((commit) => commit.sha)).toEqual([headSha]);
    expect(commits.payload.commits![0]).toMatchObject({ subject: "third line", isOnRemote: false });
    expect(commits.payload.commits![0].files!.map((file) => file.path)).toEqual(["hello.txt"]);

    const commitDiff = await ask<Extract<GitOutboundMessage, { type: "git.commitDiff.response" }>>({
      type: "git.commitDiff.request",
      requestId: "h2",
      directory: root,
      sha: headSha,
    });
    expect(commitDiff.payload.error).toBeNull();
    expect(commitDiff.payload.files![0].patch).toContain("+three");

    // Push publishes the commit; the same commit now reads as on the remote.
    const pushed = await ask<Extract<GitOutboundMessage, { type: "git.sync.response" }>>({
      type: "git.sync.request",
      requestId: "y1",
      directory: root,
      action: "push",
    });
    expect(pushed.payload).toMatchObject({ ok: true, error: null });
    expect((await git(root, ["rev-parse", "origin/main"])).trim()).toBe(headSha);

    // A second commit: push refused? It is a fast-forward, so it succeeds.
    await writeFile(join(root, "hello.txt"), "one\ntwo\nthree\nfour\n");
    await git(root, ["commit", "-q", "-am", "fourth line"]);
    const aheadCommit = (await git(root, ["rev-parse", "HEAD"])).trim();

    // Create and switch branch; checkout a dirty switch refusal is reported as reason "dirty".
    const created = await ask<
      Extract<GitOutboundMessage, { type: "git.branch.checkout.response" }>
    >({
      type: "git.branch.checkout.request",
      requestId: "b2",
      directory: root,
      branch: "feature/x",
      create: true,
    });
    expect(created.payload).toMatchObject({ error: null, branch: "feature/x", reason: null });
    expect(
      (
        await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
          type: "git.status.request",
          requestId: "s1",
          directory: root,
        })
      ).payload.branch,
    ).toBe("feature/x");

    // Invalid branch name and missing branch are refused with reasons.
    const invalid = await ask<
      Extract<GitOutboundMessage, { type: "git.branch.checkout.response" }>
    >({
      type: "git.branch.checkout.request",
      requestId: "b3",
      directory: root,
      branch: "-bad",
    });
    expect(invalid.payload).toMatchObject({ reason: "invalid" });
    const missing = await ask<
      Extract<GitOutboundMessage, { type: "git.branch.checkout.response" }>
    >({
      type: "git.branch.checkout.request",
      requestId: "b4",
      directory: root,
      branch: "no-such-branch",
    });
    expect(missing.payload).toMatchObject({ reason: "not_found" });

    // A commit on feature/x changes hello.txt; an uncommitted change to the same file now blocks
    // switching to main (whose hello.txt differs): reason "dirty", tree untouched.
    await writeFile(join(root, "hello.txt"), "feature\n");
    await git(root, ["commit", "-q", "-am", "feature change"]);
    await writeFile(join(root, "hello.txt"), "dirty\n");
    const dirtySwitch = await ask<
      Extract<GitOutboundMessage, { type: "git.branch.checkout.response" }>
    >({
      type: "git.branch.checkout.request",
      requestId: "b5",
      directory: root,
      branch: "main",
    });
    expect(dirtySwitch.payload.reason).toBe("dirty");
    expect(
      (
        await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
          type: "git.status.request",
          requestId: "s2",
          directory: root,
        })
      ).payload.branch,
    ).toBe("feature/x");

    // Stash pushes with untracked included, then switch is clean and works.
    await writeFile(join(root, "scratch.txt"), "temp\n");
    const stashed = await ask<Extract<GitOutboundMessage, { type: "git.stash.response" }>>({
      type: "git.stash.request",
      requestId: "k1",
      directory: root,
      action: "push",
      message: "wip",
    });
    expect(stashed.payload.error).toBeNull();
    expect(
      (
        await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
          type: "git.status.request",
          requestId: "s3",
          directory: root,
        })
      ).payload.files,
    ).toEqual([]);
    const nowClean = await ask<
      Extract<GitOutboundMessage, { type: "git.branch.checkout.response" }>
    >({
      type: "git.branch.checkout.request",
      requestId: "b6",
      directory: root,
      branch: "main",
    });
    expect(nowClean.payload).toMatchObject({ error: null, branch: "main" });

    // Switch back to feature/x and pop the stash: the modified file and untracked file return.
    expect(
      (
        await ask<Extract<GitOutboundMessage, { type: "git.branch.checkout.response" }>>({
          type: "git.branch.checkout.request",
          requestId: "b7",
          directory: root,
          branch: "feature/x",
        })
      ).payload.error,
    ).toBeNull();
    const popped = await ask<Extract<GitOutboundMessage, { type: "git.stash.response" }>>({
      type: "git.stash.request",
      requestId: "k2",
      directory: root,
      action: "pop",
    });
    expect(popped.payload.error).toBeNull();
    expect(await Bun.file(join(root, "hello.txt")).text()).toBe("dirty\n");
    expect(await Bun.file(join(root, "scratch.txt")).text()).toBe("temp\n");

    // Fetch succeeds; pull --ff-only refuses a diverged history.
    const fetched = await ask<Extract<GitOutboundMessage, { type: "git.sync.response" }>>({
      type: "git.sync.request",
      requestId: "y2",
      directory: root,
      action: "fetch",
    });
    expect(fetched.payload.ok).toBe(true);
    void aheadCommit;
  });

  test("history reads a branch with one git log: its root, a rename, a binary and a merge", async () => {
    const parent = await mkdtemp(join(tmpdir(), "hoorse-git-e2e-"));
    roots.push(parent);
    const root = await realpath(parent);
    // A branch no default name matches, so the latest commits are listed, the root commit included.
    await git(root, ["init", "-q", "-b", "trunk"]);
    // A user's setting that hides the root commit's files.
    await git(root, ["config", "log.showRoot", "false"]);
    const commit = async (subject: string) => {
      await git(root, ["add", "-A"]);
      await git(root, ["commit", "-q", "-m", subject]);
      return (await git(root, ["rev-parse", "HEAD"])).trim();
    };
    await writeFile(join(root, "a.txt"), "1\n2\n3\n");
    await writeFile(join(root, "bin"), new Uint8Array([0, 1, 2]));
    const rootSha = await commit("root");
    for (let i = 0; i < 12; i += 1) {
      await writeFile(join(root, "count.txt"), `${i}\n`);
      await commit(`count ${i}`);
    }
    await git(root, ["mv", "a.txt", "é b.txt"]);
    const renameSha = await commit("rename\ttab");
    await writeFile(join(root, "bin"), new Uint8Array([0, 9]));
    const binarySha = await commit("binary");
    await git(root, ["update-ref", "refs/remotes/origin/trunk", "HEAD"]);
    await git(root, ["switch", "-qc", "side"]);
    await writeFile(join(root, "side.txt"), "side\n");
    await commit("side");
    await git(root, ["switch", "-q", "trunk"]);
    await git(root, ["commit", "-q", "--allow-empty", "-m", "", "--allow-empty-message"]);
    await git(root, ["merge", "-q", "--no-ff", "side", "-m", "merge side"]);
    await connect();

    const spawn = spyOn(Bun, "spawn");
    const reply = await ask<Extract<GitOutboundMessage, { type: "git.commits.response" }>>({
      type: "git.commits.request",
      requestId: "h1",
      directory: root,
    });
    const processes = gitProcesses(spawn.mock.calls, root);
    spawn.mockRestore();

    // A constant, whatever the number of commits (three a commit made this 63).
    expect(processes).toBeLessThanOrEqual(12);
    expect(reply.payload.error).toBeNull();
    const commits = reply.payload.commits!;
    const bySha = new Map(commits.map((entry) => [entry.sha, entry]));
    expect(commits).toHaveLength(18);
    // A merge lists what it brought to the branch.
    expect(commits[0]).toMatchObject({
      subject: "merge side",
      isOnRemote: false,
      files: [{ path: "side.txt", status: "added", additions: 1, deletions: 0 }],
    });
    expect(commits.find((entry) => entry.subject === "")?.files).toEqual([]);
    expect(bySha.get(binarySha)).toMatchObject({
      isOnRemote: true,
      files: [{ path: "bin", status: "modified", additions: 0, deletions: 0, binary: true }],
    });
    expect(bySha.get(renameSha)).toMatchObject({
      subject: "rename\ttab",
      files: [
        { path: "é b.txt", originalPath: "a.txt", status: "renamed", additions: 0, deletions: 0 },
      ],
    });
    expect(bySha.get(rootSha)!.files).toEqual([
      { path: "a.txt", status: "added", additions: 3, deletions: 0 },
      { path: "bin", status: "added", additions: 0, deletions: 0, binary: true },
    ]);
  });

  test("a history too large for one git log is still listed whole", async () => {
    const parent = await mkdtemp(join(tmpdir(), "hoorse-git-e2e-"));
    roots.push(parent);
    await git(parent, ["init", "-q", "-b", "trunk"]);
    // Two commits of 12,000 long names each: more than the 8 MiB one git command may answer.
    const stream = [1, 2].map(largeCommit);
    const imported = Bun.spawn(["git", "fast-import", "--quiet"], {
      cwd: parent,
      stdin: new Blob([stream.join("")]),
      stderr: "pipe",
    });
    expect(await imported.exited).toBe(0);
    await connect();

    const reply = await ask<Extract<GitOutboundMessage, { type: "git.commits.response" }>>({
      type: "git.commits.request",
      requestId: "big",
      directory: parent,
    });
    expect(reply.payload.error).toBeNull();
    expect(reply.payload.commits!.map((entry) => [entry.subject, entry.files!.length])).toEqual([
      ["commit 2", 100],
      ["commit 1", 100],
    ]);
  }, 60_000);

  test("a large commit opens within the message limit, in one read for its counts and one for its patches", async () => {
    const { root: made } = await makeRepo();
    const root = await realpath(made);
    // Twelve files of 450 KB each, under the per-file cap and together over 4 MiB.
    const line = "x".repeat(150);
    for (let i = 10; i < 22; i += 1) {
      await writeFile(join(root, `big-${i}.txt`), `${line}\n`.repeat(3000));
    }
    await writeFile(join(root, "long.txt"), "line\n".repeat(5000));
    await writeFile(join(root, "zz small.txt"), "small\n");
    await git(root, ["add", "-A"]);
    await git(root, ["commit", "-q", "-m", "large"]);
    const sha = (await git(root, ["rev-parse", "HEAD"])).trim();
    await connect();

    const spawn = spyOn(Bun, "spawn");
    const reply = await ask<Extract<GitOutboundMessage, { type: "git.commitDiff.response" }>>({
      type: "git.commitDiff.request",
      requestId: "large",
      directory: root,
      sha,
    });
    const processes = gitProcesses(spawn.mock.calls, root);
    spawn.mockRestore();

    expect(JSON.stringify(reply).length).toBeLessThan(4.5 * 1024 * 1024);
    expect(processes).toBeLessThanOrEqual(4);
    const files = reply.payload.files!;
    expect(files).toHaveLength(14);
    const sent = files.filter((file) => !file.tooLarge);
    expect(sent.map((file) => file.path)).toEqual([
      ...Array.from({ length: 9 }, (_, i) => `big-${10 + i}.txt`),
      "zz small.txt",
    ]);
    expect(sent[0].patch!.startsWith("diff --git a/big-10.txt b/big-10.txt\n")).toBe(true);
    expect(sent.at(-1)!.patch).toContain("\n+small\n");
    expect(
      files.filter((file) => file.tooLarge).map((file) => [file.patch, file.additions]),
    ).toEqual([
      ["", 3000],
      ["", 3000],
      ["", 3000],
      ["", 5000],
    ]);
  }, 60_000);

  test("a merge is shown against its first parent, with accented names as they are", async () => {
    const { root } = await makeRepo();
    const lines = Array.from({ length: 30 }, (_, i) => `${i}`);
    const write = (name: string, at: number, text: string) =>
      writeFile(join(root, name), `${lines.with(at, text).join("\n")}\n`);
    const commit = async (message: string) => {
      await git(root, ["add", "-A"]);
      await git(root, ["commit", "-q", "-m", message]);
    };
    await write("both é.txt", 0, "0");
    await write("clash.txt", 0, "0");
    await commit("base");
    await git(root, ["switch", "-qc", "side"]);
    await write("both é.txt", 1, "side");
    await write("clash.txt", 5, "side");
    await commit("side");
    await git(root, ["switch", "-q", "main"]);
    await write("both é.txt", 25, "main");
    await write("clash.txt", 5, "main");
    await commit("main");
    await git(root, ["merge", "-q", "side"]).catch(() => {});
    await write("clash.txt", 5, "resolved");
    await commit("merge");
    const sha = (await git(root, ["rev-parse", "HEAD"])).trim();
    await connect();

    const reply = await ask<Extract<GitOutboundMessage, { type: "git.commitDiff.response" }>>({
      type: "git.commitDiff.request",
      requestId: "merge",
      directory: root,
      sha,
    });
    const files = reply.payload.files!;
    expect(files.map((file) => [file.path, file.additions, file.deletions])).toEqual([
      ["both é.txt", 1, 1],
      ["clash.txt", 1, 1],
    ]);
    // What the merge brought to the branch: the other side's line, and the resolved one.
    expect(files[0].patch!.startsWith("diff --git a/both é.txt b/both é.txt\n")).toBe(true);
    expect(files[0].patch).toContain("\n+side\n");
    expect(files[1].patch).toContain("\n-main\n+resolved\n");
  });

  test("a renamed file is one entry holding its edit, beside one too large to send", async () => {
    const { root } = await makeRepo();
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
    await writeFile(join(root, "old é.txt"), `${lines.join("\n")}\n`);
    await git(root, ["add", "-A"]);
    await git(root, ["commit", "-q", "-m", "before"]);
    await git(root, ["mv", "old é.txt", "new é.txt"]);
    await writeFile(join(root, "new é.txt"), `${lines.with(3, "edited").join("\n")}\n`);
    await writeFile(join(root, "big.txt"), "x\n".repeat(5000));
    await git(root, ["add", "-A"]);
    await git(root, ["commit", "-q", "-m", "move"]);
    // The user's own settings must not undo it.
    await git(root, ["config", "diff.renames", "false"]);
    const sha = (await git(root, ["rev-parse", "HEAD"])).trim();
    await connect();

    const reply = await ask<Extract<GitOutboundMessage, { type: "git.commitDiff.response" }>>({
      type: "git.commitDiff.request",
      requestId: "move",
      directory: root,
      sha,
    });
    const moved = reply.payload.files!.find((file) => file.path === "new é.txt")!;
    expect(moved).toMatchObject({
      originalPath: "old é.txt",
      status: "renamed",
      additions: 1,
      deletions: 1,
    });
    expect(moved.patch).toContain("rename from old é.txt\nrename to new é.txt\n");
    expect(moved.patch).toContain("\n-line 3\n+edited\n");
    expect(reply.payload.files!.map((file) => [file.path, file.tooLarge])).toEqual([
      ["big.txt", true],
      ["new é.txt", false],
    ]);
  });

  test("status and history reads asked together run git once, and none is shared across a change", async () => {
    const { root: made } = await makeRepo();
    const root = await realpath(made);
    await git(root, ["commit", "-q", "--allow-empty", "-m", "ahead"]);
    await writeFile(join(root, "new.txt"), "new\n");
    await connect();
    const counted = async <T>(run: () => Promise<T>) => {
      const spawn = spyOn(Bun, "spawn");
      const result = await run();
      const processes = gitProcesses(spawn.mock.calls, root);
      spawn.mockRestore();
      return { result, processes };
    };
    const status = (requestId: string) =>
      ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
        type: "git.status.request",
        requestId,
        directory: root,
      });
    const history = (requestId: string) =>
      ask<Extract<GitOutboundMessage, { type: "git.commits.response" }>>({
        type: "git.commits.request",
        requestId,
        directory: root,
        limit: 100,
      });

    const one = await counted(() => Promise.all([status("s1"), history("h1")]));
    const many = await counted(() =>
      Promise.all([status("s2"), status("s3"), status("s4"), history("h2"), history("h3")]),
    );
    expect(many.processes).toBe(one.processes);
    for (const reply of many.result.slice(0, 3)) {
      expect({ ...reply.payload, requestId: "s1" }).toEqual(one.result[0].payload);
    }

    // A history read is not queued, so one can still be running when a commit's reply is sent. The
    // read sent after that reply must not take its answer. This `git` answers `log` a second late.
    const bin = await mkdtemp(join(tmpdir(), "hoorse-git-e2e-bin-"));
    roots.push(bin);
    const marker = join(bin, "logged");
    const real = Bun.which("git")!;
    await hook(
      bin,
      "git",
      `case " $* " in *" log "*) "${real}" "$@"; touch "${marker}"; sleep 1; exit;; esac\nexec "${real}" "$@"`,
    );
    const searched = process.env.PATH;
    process.env.PATH = `${bin}:${searched}`;
    // A stopped clock: the two reads are apart only because of the commit between them.
    const clock = spyOn(Date, "now").mockReturnValue(Date.now());
    const early = history("h4");
    await waitFor(async () => expect(await Bun.file(marker).exists()).toBe(true));
    await git(root, ["add", "new.txt"]);
    const committed = await ask<Extract<GitOutboundMessage, { type: "git.commit.response" }>>({
      type: "git.commit.request",
      requestId: "c1",
      directory: root,
      message: "while reading",
    });
    const late = await history("h5");
    clock.mockRestore();
    process.env.PATH = searched;
    expect(committed.payload.error).toBeNull();
    const subjects = (reply: typeof late) => reply.payload.commits!.map((entry) => entry.subject);
    expect(subjects(await early)).toEqual(["ahead"]);
    expect(subjects(late)).toEqual(["while reading", "ahead"]);
  }, 20_000);

  test("commits ahead are counted from the remote's default branch, a line once", async () => {
    const { root, remote } = await makeRepo();
    // The only remote is not called origin, and the local main is behind it.
    const work = join(root, "..", "fork");
    await git(root, ["clone", "-q", "-o", "upstream", remote, work]);
    const commit = async (cwd: string, text: string) => {
      await writeFile(join(cwd, "hello.txt"), text);
      await git(cwd, ["commit", "-qam", text.replaceAll("\n", " ")]);
    };
    await commit(root, "one\ntwo\ntheirs\n");
    await git(root, ["push", "-q", "origin", "main"]);
    await git(work, ["fetch", "-q", "upstream"]);
    await git(work, ["switch", "-qc", "feature", "upstream/main"]);
    await commit(work, "one\ntwo\ntheirs\ndraft\n");
    await commit(work, "one\ntwo\ntheirs\nfinal\n");
    await connect();

    const reply = await ask<Extract<GitOutboundMessage, { type: "git.commits.response" }>>({
      type: "git.commits.request",
      requestId: "ahead",
      directory: work,
    });
    expect(reply.payload.baseRef).toBe("upstream/main");
    expect(reply.payload.commits).toHaveLength(2);
    expect(reply.payload.total).toEqual({ additions: 1, deletions: 0 });
  });

  test("a conflicted file is shown against HEAD, one we deleted as theirs adds it", async () => {
    const { root } = await makeRepo();
    await writeFile(join(root, "gone.txt"), "kept\n");
    await git(root, ["add", "gone.txt"]);
    await git(root, ["commit", "-q", "-m", "add gone"]);
    await git(root, ["switch", "-q", "-c", "side"]);
    await writeFile(join(root, "hello.txt"), "one\nside\n");
    await writeFile(join(root, "gone.txt"), "kept\nby them\n");
    await git(root, ["commit", "-q", "-am", "side change"]);
    await git(root, ["switch", "-q", "main"]);
    await writeFile(join(root, "hello.txt"), "one\nmain\n");
    await git(root, ["rm", "-q", "gone.txt"]);
    await git(root, ["commit", "-q", "-am", "main change"]);
    await git(root, ["merge", "side"]).catch(() => undefined);
    await connect();
    const diff = async (path: string) => {
      const reply = await ask<Extract<GitOutboundMessage, { type: "git.diff.response" }>>({
        type: "git.diff.request",
        requestId: path,
        directory: root,
        path,
        staged: false,
      });
      return reply.payload.file!;
    };

    const both = await diff("hello.txt");
    expect(both.patch).toMatch(/^@@ -1,2 \+1,6 @@/m);
    expect(both.patch).toContain("\n+<<<<<<< HEAD\n");
    expect(both).toMatchObject({ additions: 4, deletions: 0 });
    const theirs = await diff("gone.txt");
    expect(theirs.patch).toContain("+by them");
    expect(theirs).toMatchObject({ status: "added", additions: 2 });
  });

  test("a new link is shown as the path it points to, never the file behind it", async () => {
    const { root } = await makeRepo();
    const outside = await mkdtemp(join(tmpdir(), "hoorse-git-e2e-outside-"));
    roots.push(outside);
    await writeFile(join(outside, "secret.txt"), "one secret\ntwo secret\n");
    await symlink(join(outside, "secret.txt"), join(root, "link"));
    await symlink("nowhere", join(root, "broken"));
    await connect();
    const status = await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
      type: "git.status.request",
      requestId: "s1",
      directory: root,
    });
    expect(status.payload.files!.map((file) => [file.path, file.additions])).toEqual([
      ["broken", 1],
      ["link", 1],
    ]);
    for (const [path, target] of [
      ["link", join(outside, "secret.txt")],
      ["broken", "nowhere"],
    ]) {
      const reply = await ask<Extract<GitOutboundMessage, { type: "git.diff.response" }>>({
        type: "git.diff.request",
        requestId: path,
        directory: root,
        path,
        staged: false,
      });
      expect(reply.payload.file!.patch).toBe(
        [
          `diff --git a/${path} b/${path}`,
          "new file mode 120000",
          "--- /dev/null",
          `+++ b/${path}`,
          "@@ -0,0 +1,1 @@",
          `+${target}`,
          "\\ No newline at end of file",
        ].join("\n"),
      );
    }
  });

  test("over 5,000 changed files, the status says it is cut instead of failing", async () => {
    const { root } = await makeRepo();
    // Names as long as a dependency folder's, so "Stage all" of the listed ones is a long command.
    const folder = join(
      root,
      "node_modules",
      "a-package-with-a-long-name",
      "distribution",
      "compiled-output",
    );
    await mkdir(folder, { recursive: true });
    await Promise.all(
      Array.from({ length: 5001 }, (_, i) =>
        writeFile(join(folder, `generated-module-${String(i).padStart(5, "0")}.js`), "x\n"),
      ),
    );
    await connect();
    const reply = await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
      type: "git.status.request",
      requestId: "many",
      directory: root,
    });
    expect(reply.payload.error ?? null).toBeNull();
    expect(reply.payload.truncated).toBe(true);
    expect(reply.payload.files).toHaveLength(5000);
    const paths = reply.payload.files!.map((file) => file.path);
    expect(await mutate("git.stage.request", root, { paths })).toBeNull();
    expect(await porcelain(root)).toContain("generated-module-04999.js");
  }, 60_000);

  test("a refused push, a pull that cannot fast-forward, no remote, a detached HEAD and a missing start point each say so", async () => {
    type Sync = Extract<GitOutboundMessage, { type: "git.sync.response" }>;
    type Checkout = Extract<GitOutboundMessage, { type: "git.branch.checkout.response" }>;
    const sync = (directory: string, action: "pull" | "push") =>
      ask<Sync>({ type: "git.sync.request", requestId: crypto.randomUUID(), directory, action });
    const { root, remote, baseSha } = await makeRepo();
    await connect();

    // The remote moves on while this clone commits too: a push is refused, and a pull neither
    // merges nor moves HEAD.
    const other = join(root, "..", "other");
    await git(root, ["clone", "-q", remote, other]);
    await writeFile(join(other, "remote.txt"), "remote\n");
    await git(other, ["add", "remote.txt"]);
    await git(other, ["commit", "-q", "-m", "remote change"]);
    await git(other, ["push", "-q", "origin", "main"]);
    await writeFile(join(root, "local.txt"), "local\n");
    await git(root, ["add", "local.txt"]);
    await git(root, ["commit", "-q", "-m", "local change"]);
    const local = (await git(root, ["rev-parse", "HEAD"])).trim();
    expect((await sync(root, "push")).payload).toMatchObject({
      ok: false,
      error: "Push rejected: the remote has commits you do not have. Pull first.",
    });
    // Git prints fetch's "From <remote>" line and hints before the refusal; the refusal is what shows.
    const pulled = await sync(root, "pull");
    expect(pulled.payload).toMatchObject({
      ok: false,
      error: "Not possible to fast-forward, aborting.",
    });
    expect((await git(root, ["rev-parse", "HEAD"])).trim()).toBe(local);
    expect(await git(root, ["rev-list", "--merges", "HEAD"])).toBe("");

    // A detached HEAD has no branch to push.
    await git(root, ["checkout", "-q", "--detach"]);
    expect((await sync(root, "push")).payload).toMatchObject({
      ok: false,
      error: "Cannot push a detached HEAD.",
    });
    await git(root, ["checkout", "-q", "main"]);

    // A repository that never had a remote says so.
    const lonely = join(root, "..", "lonely");
    await mkdir(lonely);
    await git(lonely, ["init", "-q", "-b", "main"]);
    await writeFile(join(lonely, "a.txt"), "a\n");
    await git(lonely, ["add", "a.txt"]);
    await git(lonely, ["commit", "-q", "-m", "first"]);
    expect((await sync(lonely, "push")).payload).toMatchObject({
      ok: false,
      error: "No remote is configured for this repository.",
    });

    // A new branch can start at any commit; one that does not exist is refused by name and
    // creates nothing.
    const fromBase = await ask<Checkout>({
      type: "git.branch.checkout.request",
      requestId: "from-base",
      directory: root,
      branch: "from-base",
      create: true,
      startPoint: baseSha,
    });
    expect(fromBase.payload).toMatchObject({ error: null, branch: "from-base", reason: null });
    expect((await git(root, ["rev-parse", "HEAD"])).trim()).toBe(baseSha);
    const missing = await ask<Checkout>({
      type: "git.branch.checkout.request",
      requestId: "ghost",
      directory: root,
      branch: "ghost",
      create: true,
      startPoint: "no-such-ref",
    });
    expect(missing.payload).toMatchObject({
      error: "Start point no-such-ref was not found.",
      reason: "not_found",
    });
    expect(await git(root, ["branch", "--list", "ghost"])).toBe("");
  });

  test("a diff says why it has no patch: binary, too large, empty, deleted and renamed", async () => {
    type Diff = Extract<GitOutboundMessage, { type: "git.diff.response" }>;
    const diff = async (
      directory: string,
      path: string,
      options: { staged?: boolean; originalPath?: string } = {},
    ) => {
      const reply = await ask<Diff>({
        type: "git.diff.request",
        requestId: crypto.randomUUID(),
        directory,
        path,
        staged: options.staged ?? false,
        ...(options.originalPath ? { originalPath: options.originalPath } : {}),
      });
      expect(reply.payload.error).toBeNull();
      return reply.payload.file!;
    };
    const { root } = await makeRepo();
    await connect();
    const lines = (text: string) => Array.from({ length: 12_000 }, () => text + "\n").join("");

    // Files git does not track yet get a synthetic patch, or none, for what a patch cannot show.
    await writeFile(join(root, "empty.txt"), "");
    await writeFile(join(root, "no-newline.txt"), "x");
    await writeFile(join(root, "bin.dat"), new Uint8Array([1, 0, 2]));
    await writeFile(join(root, "huge.txt"), lines("a".repeat(48)));
    expect(await diff(root, "empty.txt")).toMatchObject({
      additions: 0,
      patch: "",
      tooLarge: false,
    });
    const noNewline = await diff(root, "no-newline.txt");
    expect(noNewline).toMatchObject({ status: "untracked", additions: 1 });
    expect(noNewline.patch).toContain("+x\n\\ No newline at end of file");
    expect(await diff(root, "bin.dat")).toMatchObject({ binary: true, additions: 0, patch: "" });
    expect(await diff(root, "huge.txt")).toMatchObject({ tooLarge: true, patch: "" });

    // Tracked files: a changed binary has no patch, and a rewrite past the cap keeps its counts.
    await writeFile(join(root, "tracked.bin"), new Uint8Array([1, 0, 2]));
    await writeFile(join(root, "big.txt"), lines("old ".repeat(12)));
    await git(root, ["add", "tracked.bin", "big.txt"]);
    await git(root, ["commit", "-q", "-m", "binary and big"]);
    await writeFile(join(root, "tracked.bin"), new Uint8Array([1, 0, 3]));
    await writeFile(join(root, "big.txt"), lines("new ".repeat(12)));
    expect(await diff(root, "tracked.bin")).toMatchObject({
      status: "modified",
      binary: true,
      patch: "",
    });
    expect(await diff(root, "big.txt")).toMatchObject({
      additions: 12_000,
      deletions: 12_000,
      patch: "",
      tooLarge: true,
    });

    // A staged delete and a staged rename name their kind and the old path.
    await git(root, ["checkout", "-q", "--", "tracked.bin", "big.txt"]);
    await git(root, ["rm", "-q", "tracked.bin"]);
    await git(root, ["mv", "hello.txt", "renamed.txt"]);
    expect(await diff(root, "tracked.bin", { staged: true })).toMatchObject({ status: "deleted" });
    expect(
      await diff(root, "renamed.txt", { staged: true, originalPath: "hello.txt" }),
    ).toMatchObject({ status: "renamed", originalPath: "hello.txt", additions: 0, deletions: 0 });

    // A commit that is not a hash, or not in this repository, is refused with its own words.
    for (const [sha, error] of [
      ["not-a-hash", "Invalid commit."],
      ["deadbeef", "Commit not found."],
    ] as const) {
      const reply = await ask<Extract<GitOutboundMessage, { type: "git.commitDiff.response" }>>({
        type: "git.commitDiff.request",
        requestId: crypto.randomUUID(),
        directory: root,
        sha,
      });
      expect(reply.payload).toMatchObject({ files: [], error });
    }
  });

  test("status lists a rename with its old path and a conflicted merge as unmerged", async () => {
    type Status = Extract<GitOutboundMessage, { type: "git.status.response" }>;
    const status = async (directory: string) =>
      (
        await ask<Status>({
          type: "git.status.request",
          requestId: crypto.randomUUID(),
          directory,
        })
      ).payload;
    const { root } = await makeRepo();
    await connect();

    await git(root, ["mv", "hello.txt", "renamed.txt"]);
    const renamed = await status(root);
    expect(renamed.operation).toBeNull();
    expect(renamed.files).toMatchObject([
      { path: "renamed.txt", originalPath: "hello.txt", index: "R", staged: true },
    ]);
    await git(root, ["reset", "-q", "--hard"]);

    // Both branches change the same line; the merge stops with the file unmerged.
    await git(root, ["switch", "-q", "-c", "side"]);
    await writeFile(join(root, "hello.txt"), "one\nside\n");
    await git(root, ["commit", "-q", "-am", "side change"]);
    await git(root, ["switch", "-q", "main"]);
    await writeFile(join(root, "hello.txt"), "one\nmain\n");
    await git(root, ["commit", "-q", "-am", "main change"]);
    await git(root, ["merge", "side"]).catch(() => undefined);
    const merging = await status(root);
    expect(merging.operation).toBe("merge");
    expect(merging.files).toMatchObject([{ path: "hello.txt", index: "U", worktree: "U" }]);
    expect(await Bun.file(join(root, "hello.txt")).text()).toContain("<<<<<<<");

    await git(root, ["merge", "--abort"]);
    const aborted = await status(root);
    expect(aborted.operation).toBeNull();
    expect(aborted.files).toEqual([]);
  });

  test("answers a folder outside git as isRepo:false, also under a repository", async () => {
    await connect();
    const outside = await mkdtemp(join(tmpdir(), "hoorse-no-git-"));
    roots.push(outside);
    const noRepo = await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
      type: "git.status.request",
      requestId: "n1",
      directory: outside,
    });
    expect(noRepo.payload).toMatchObject({ isRepo: false });
    const diff = await ask<Extract<GitOutboundMessage, { type: "git.diff.response" }>>({
      type: "git.diff.request",
      requestId: "n2",
      directory: outside,
      path: "x.txt",
      staged: false,
    });
    expect(diff.payload).toMatchObject({ file: null });
    expect(diff.payload.error).toContain("Not a Git repository");
    // A temp folder whose ancestor is a repository must still read as "not a repository".
    const nested = join(outside, "plain");
    await mkdir(nested);
    const nestedHead = await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
      type: "git.status.request",
      requestId: "n3",
      directory: nested,
    });
    expect(nestedHead.payload).toMatchObject({ isRepo: false });
  });

  test("counts what removing a worktree would lose: commits on no branch, tag or remote", async () => {
    const { root } = await makeRepo();
    // As OpenCode makes one: on a detached HEAD.
    const tree = join(root, "..", "tree");
    await git(root, ["worktree", "add", "-q", "--detach", tree]);
    await connect(["files.read"]);
    const read = async (requestId: string, directory = tree) =>
      (
        await ask<Extract<GitOutboundMessage, { type: "git.worktree.unreachable.response" }>>({
          type: "git.worktree.unreachable.request",
          requestId,
          directory,
        })
      ).payload;
    expect(await read("u1")).toEqual({ requestId: "u1", error: null, count: 0 });

    for (const name of ["a.txt", "b.txt"]) {
      await writeFile(join(tree, name), name);
      await git(tree, ["add", name]);
      await git(tree, ["commit", "-q", "-m", name]);
    }
    const sha = (await git(tree, ["rev-parse", "--short", "HEAD"])).trim();
    expect(await read("u2")).toEqual({
      requestId: "u2",
      error: null,
      count: 2,
      branch: `kept-${sha}`,
    });
    // The offered name is one the repository does not have.
    await git(root, ["branch", `kept-${sha}`, "main"]);
    expect((await read("u3")).branch).toBe(`kept-${sha}-2`);
    // A tag or a remote branch holds them as well as a branch does.
    await git(tree, ["push", "-q", "origin", "HEAD:refs/heads/elsewhere"]);
    expect((await read("u4")).count).toBe(0);

    const outside = await mkdtemp(join(tmpdir(), "hoorse-no-git-"));
    roots.push(outside);
    const refused = await read("u5", outside);
    expect(refused.error).toContain("Not a Git repository");
    expect(refused.count).toBeUndefined();
  });

  test("requires files.read for git reads and files.write for mutations", async () => {
    const { root } = await makeRepo();
    const reader = await connect(["files.read"]);
    // Reads succeed with files.read only.
    const status = await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
      type: "git.status.request",
      requestId: "r1",
      directory: root,
    });
    expect(status.payload.isRepo).toBe(true);
    // Mutations are refused: rpc_error with access_denied for files.write.
    reader.send({
      type: "git.stage.request",
      requestId: "w1",
      directory: root,
      paths: ["hello.txt"],
    });
    const refusal = await reader.reply("rpc_error", "w1", { timeout: 5000 });
    expect(refusal.payload).toMatchObject({
      code: "access_denied",
      requestType: "git.stage.request",
    });
  });
});

/** A repository on `main` whose merge of `side` stopped with `hello.txt` unmerged. */
async function conflictedRepo() {
  const repo = await makeRepo();
  const { root } = repo;
  await git(root, ["switch", "-q", "-c", "side"]);
  await writeFile(join(root, "hello.txt"), "one\nside\n");
  await git(root, ["commit", "-q", "-am", "side change"]);
  await git(root, ["switch", "-q", "main"]);
  await writeFile(join(root, "hello.txt"), "one\nmain\n");
  await git(root, ["commit", "-q", "-am", "main change"]);
  await git(root, ["merge", "side"]).catch(() => undefined);
  return repo;
}

type Mutation = Extract<
  GitOutboundMessage,
  { type: "git.stage.response" | "git.unstage.response" | "git.discard.response" }
>;
const mutate = async (
  type: "git.stage.request" | "git.unstage.request" | "git.discard.request",
  directory: string,
  {
    paths,
    all,
    ...discard
  }: { paths?: string[]; all?: boolean; untracked?: boolean; staged?: boolean },
) => {
  const request = { requestId: crypto.randomUUID(), directory };
  const reply = await ask<Mutation>(
    type === "git.discard.request"
      ? { ...request, ...discard, type, paths: paths ?? [] }
      : { ...request, type, paths, all },
  );
  return reply.payload.error;
};
type StashReply = Extract<GitOutboundMessage, { type: "git.stash.response" }>;
const stash = async (
  directory: string,
  action: "push" | "pop" | "find",
  extra: { message?: string; entry?: string } = {},
) =>
  (
    await ask<StashReply>({
      type: "git.stash.request",
      requestId: crypto.randomUUID(),
      directory,
      action,
      ...extra,
    })
  ).payload;
const porcelain = (root: string) => git(root, ["status", "--porcelain", "--untracked-files=all"]);
const read = (root: string, path: string) => Bun.file(join(root, path)).text();
const exists = (root: string, path: string) => Bun.file(join(root, path)).exists();

describe("git daemon mutations keep what was not picked", () => {
  test("a path with glob characters is that one file, in discard and in both diffs", async () => {
    const { root } = await makeRepo();
    await connect();
    await mkdir(join(root, "app"));
    for (const name of ["[id].tsx", "d.tsx", "i.tsx"]) {
      await writeFile(join(root, "app", name), `${name}\n`);
    }
    expect(
      await mutate("git.discard.request", root, { paths: ["app/[id].tsx"], untracked: true }),
    ).toBeNull();
    expect(await porcelain(root)).toBe("?? app/d.tsx\n?? app/i.tsx\n");

    await writeFile(join(root, "app", "[id].tsx"), "id\n");
    await git(root, ["add", "-A"]);
    await git(root, ["commit", "-q", "-m", "three"]);
    for (const name of ["[id].tsx", "d.tsx"]) {
      await writeFile(join(root, "app", name), `changed ${name}\n`);
    }
    const diff = await ask<Extract<GitOutboundMessage, { type: "git.diff.response" }>>({
      type: "git.diff.request",
      requestId: "glob-diff",
      directory: root,
      path: "app/[id].tsx",
      staged: false,
    });
    expect(diff.payload.file!.patch).not.toContain("d.tsx");
    await git(root, ["commit", "-q", "-am", "both"]);
    const commitDiff = await ask<Extract<GitOutboundMessage, { type: "git.commitDiff.response" }>>({
      type: "git.commitDiff.request",
      requestId: "glob-commit",
      directory: root,
      sha: (await git(root, ["rev-parse", "HEAD"])).trim(),
    });
    const own = commitDiff.payload.files!.find((file) => file.path === "app/[id].tsx")!;
    expect(own.patch).not.toContain("d.tsx");
  });

  test("discard refuses a conflicted file and leaves a hand-resolved one as written", async () => {
    const { root } = await conflictedRepo();
    await connect();
    await writeFile(join(root, "hello.txt"), "resolved by hand\n");
    expect(await mutate("git.discard.request", root, { paths: ["hello.txt"] })).toContain(
      "unresolved merge conflicts",
    );
    expect(await read(root, "hello.txt")).toBe("resolved by hand\n");
    expect(await porcelain(root)).toBe("UU hello.txt\n");
  });

  test("stage all refuses while a file is unmerged; staging that file resolves it", async () => {
    const { root } = await conflictedRepo();
    await connect();
    await writeFile(join(root, "other.txt"), "other\n");
    expect(await mutate("git.stage.request", root, { all: true })).toBe(
      "Resolve the merge conflicts first, then stage each conflicted file.",
    );
    expect(await porcelain(root)).toBe("UU hello.txt\n?? other.txt\n");
    await writeFile(join(root, "hello.txt"), "one\nboth\n");
    expect(await mutate("git.stage.request", root, { paths: ["hello.txt"] })).toBeNull();
    expect(await mutate("git.stage.request", root, { all: true })).toBeNull();
    expect(await porcelain(root)).toBe("M  hello.txt\nA  other.txt\n");
  });

  test("unstage says why it failed and never stages a file for deletion", async () => {
    const { root } = await makeRepo();
    await connect();
    await writeFile(join(root, "HEAD"), "not the ref\n");
    await git(root, ["add", "HEAD"]);
    await git(root, ["commit", "-q", "-m", "a file named HEAD"]);
    await writeFile(join(root, "hello.txt"), "changed\n");
    await git(root, ["add", "hello.txt"]);
    expect(await mutate("git.unstage.request", root, { all: true })).toBeNull();
    expect(await porcelain(root)).toBe(" M hello.txt\n");

    await git(root, ["add", "hello.txt"]);
    await writeFile(join(root, ".git", "index.lock"), "");
    expect(await mutate("git.unstage.request", root, { paths: ["hello.txt"] })).toContain(
      "index.lock",
    );
    expect(await mutate("git.unstage.request", root, { all: true })).toContain("index.lock");
    // Discard stops on that failure instead of going on to the file.
    expect(
      await mutate("git.discard.request", root, { paths: ["hello.txt"], staged: true }),
    ).toContain("index.lock");
    expect(await read(root, "hello.txt")).toBe("changed\n");
  });

  test("discard from Changes keeps staged edits and restores the file from the index", async () => {
    const { root } = await makeRepo();
    await connect();
    await writeFile(join(root, "hello.txt"), "staged\n");
    await writeFile(join(root, "added.txt"), "staged new\n");
    await git(root, ["add", "hello.txt", "added.txt"]);
    await writeFile(join(root, "hello.txt"), "later\n");
    await writeFile(join(root, "added.txt"), "later new\n");
    for (const path of ["hello.txt", "added.txt"]) {
      expect(await mutate("git.discard.request", root, { paths: [path] })).toBeNull();
    }
    expect(await porcelain(root)).toBe("A  added.txt\nM  hello.txt\n");
    expect(await read(root, "hello.txt")).toBe("staged\n");
    expect(await read(root, "added.txt")).toBe("staged new\n");
    // Nothing is left to discard outside the index, so a request without `staged` changes nothing.
    expect(await mutate("git.discard.request", root, { paths: ["hello.txt"] })).toBe(
      "hello.txt has only staged changes. Discard it under Staged.",
    );
  });

  test("discard from Staged goes back to HEAD, for new and renamed files too", async () => {
    const { root } = await makeRepo();
    await connect();
    const content = "one\ntwo\nthree\nfour\nfive\n";
    await writeFile(join(root, "old.txt"), content);
    await git(root, ["add", "old.txt"]);
    await git(root, ["commit", "-q", "-m", "old"]);

    await writeFile(join(root, "added.txt"), "new\n");
    await git(root, ["add", "added.txt"]);
    // Removing a file needs the same confirmation as an untracked one, asked before the index moves.
    expect(await mutate("git.discard.request", root, { paths: ["added.txt"], staged: true })).toBe(
      "added.txt is new; confirming removal is required.",
    );
    expect(await porcelain(root)).toBe("A  added.txt\n");
    expect(
      await mutate("git.discard.request", root, {
        paths: ["added.txt"],
        staged: true,
        untracked: true,
      }),
    ).toBeNull();
    expect(await porcelain(root)).toBe("");
    expect(await exists(root, "added.txt")).toBe(false);

    await git(root, ["mv", "old.txt", "new.txt"]);
    expect(
      await mutate("git.discard.request", root, {
        paths: ["new.txt", "old.txt"],
        staged: true,
        untracked: true,
      }),
    ).toBeNull();
    expect(await porcelain(root)).toBe("");
    expect(await read(root, "old.txt")).toBe(content);

    // The old name in use again is a file of its own: its content stays.
    await git(root, ["mv", "old.txt", "new.txt"]);
    await writeFile(join(root, "old.txt"), "written after the rename\n");
    expect(
      await mutate("git.discard.request", root, {
        paths: ["new.txt", "old.txt"],
        staged: true,
        untracked: true,
      }),
    ).toBeNull();
    expect(await porcelain(root)).toBe(" M old.txt\n");
    expect(await read(root, "old.txt")).toBe("written after the rename\n");
  });

  test("discard removes an intent-to-add file instead of emptying it", async () => {
    const { root } = await makeRepo();
    await connect();
    await writeFile(join(root, "intent.txt"), "not staged yet\n");
    await git(root, ["add", "-N", "intent.txt"]);
    expect(await mutate("git.discard.request", root, { paths: ["intent.txt"] })).toBe(
      "intent.txt is new; confirming removal is required.",
    );
    expect(await read(root, "intent.txt")).toBe("not staged yet\n");
    expect(
      await mutate("git.discard.request", root, { paths: ["intent.txt"], untracked: true }),
    ).toBeNull();
    expect(await porcelain(root)).toBe("");
    expect(await exists(root, "intent.txt")).toBe(false);
  });

  test("the stash of 'Stash & switch' is found on its branch and popped by id, not as the newest", async () => {
    const { root } = await makeRepo();
    await connect();
    await writeFile(join(root, "hello.txt"), "switch work\n");
    await writeFile(join(root, "new.txt"), "new\n");
    expect((await stash(root, "push", { message: "hoorse: switch to feature" })).error).toBeNull();
    const { entry } = await stash(root, "find");
    expect(entry).toMatch(/^[0-9a-f]{40}$/);
    // A newer stash of your own stays where it is.
    await writeFile(join(root, "hello.txt"), "mine\n");
    await git(root, ["stash", "push", "-q", "-m", "mine"]);
    await git(root, ["switch", "-q", "-c", "feature"]);
    expect((await stash(root, "find")).entry).toBeNull();
    await git(root, ["switch", "-q", "main"]);
    expect((await stash(root, "pop", { entry: entry! })).error).toBeNull();
    expect(await read(root, "hello.txt")).toBe("switch work\n");
    expect(await read(root, "new.txt")).toBe("new\n");
    expect(await git(root, ["stash", "list", "--format=%gs"])).toBe("On main: mine\n");
    expect((await stash(root, "pop", { entry: entry! })).error).toBe(
      "Those stashed changes are no longer in the stash.",
    );
    expect(await read(root, "hello.txt")).toBe("switch work\n");
  });

  test("restoring a stash that conflicts says so and keeps the entry", async () => {
    const { root } = await makeRepo();
    await connect();
    await writeFile(join(root, "hello.txt"), "stashed\n");
    await stash(root, "push", { message: "hoorse: switch to feature" });
    const { entry } = await stash(root, "find");
    await writeFile(join(root, "hello.txt"), "committed since\n");
    await git(root, ["commit", "-q", "-am", "since"]);
    expect((await stash(root, "pop", { entry: entry! })).error).toBe(
      "The stashed changes conflict with this branch. Resolve the conflicted files; the stash entry is kept.",
    );
    expect(await porcelain(root)).toBe("UU hello.txt\n");
    expect((await stash(root, "find")).entry).toBe(entry);
  });

  test("discard says so when a submodule or a nested repository is left as it was", async () => {
    const { root } = await makeRepo();
    const library = await makeRepo();
    await connect();
    await git(root, [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      "-q",
      library.root,
      "sub",
    ]);
    await git(root, ["commit", "-q", "-m", "submodule"]);
    await writeFile(join(root, "sub", "hello.txt"), "edited inside\n");
    const nested = join(root, "nested");
    await mkdir(nested);
    await git(nested, ["init", "-q", "-b", "main"]);
    await writeFile(join(nested, "a.txt"), "a\n");

    expect(await mutate("git.discard.request", root, { paths: ["sub"] })).toBe(
      "sub still has changes. A submodule or a nested repository is discarded from inside it.",
    );
    expect(await mutate("git.discard.request", root, { paths: ["nested/"], untracked: true })).toBe(
      "nested/ still has changes. A submodule or a nested repository is discarded from inside it.",
    );
    expect(await read(root, "sub/hello.txt")).toBe("edited inside\n");
    expect(await read(root, "nested/a.txt")).toBe("a\n");
  });
});

type SyncReply = Extract<GitOutboundMessage, { type: "git.sync.response" }>;
type Branches = Extract<GitOutboundMessage, { type: "git.branches.response" }>;
type CheckoutReply = Extract<GitOutboundMessage, { type: "git.branch.checkout.response" }>;
const sync = async (directory: string, action: "pull" | "push") =>
  (
    await ask<SyncReply>({
      type: "git.sync.request",
      requestId: crypto.randomUUID(),
      directory,
      action,
    })
  ).payload;
const checkout = async (
  directory: string,
  input: { branch: string; create?: boolean; startPoint?: string },
) =>
  (
    await ask<CheckoutReply>({
      type: "git.branch.checkout.request",
      requestId: crypto.randomUUID(),
      directory,
      ...input,
    })
  ).payload;
const rev = async (directory: string, ref: string) =>
  (await git(directory, ["rev-parse", ref])).trim();
const commitFile = async (directory: string, name: string, content: string) => {
  await writeFile(join(directory, name), content);
  await git(directory, ["add", "--", name]);
  await git(directory, ["commit", "-q", "-m", name]);
  return rev(directory, "HEAD");
};
const hook = (directory: string, name: string, script: string) =>
  writeFile(join(directory, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
describe("git daemon pushes, pulls and names", () => {
  test("a branch started from origin/main is pushed under its own name, never to main", async () => {
    const { root, remote, baseSha } = await makeRepo();
    await connect();
    for (const [branch, pushDefault] of [
      ["feature", "simple"],
      ["other", "upstream"],
    ]) {
      await git(root, ["switch", "-q", "-c", branch, "origin/main"]);
      await git(root, ["config", "push.default", pushDefault]);
      const head = await commitFile(root, `${branch}.txt`, "work\n");
      expect(await sync(root, "push")).toMatchObject({ ok: true, error: null });
      expect(await rev(remote, "main")).toBe(baseSha);
      expect(await rev(remote, branch)).toBe(head);
      expect(await git(root, ["rev-parse", "--abbrev-ref", "@{u}"])).toBe(`origin/${branch}\n`);
    }

    // A differently named upstream that is not the remote's default is deliberate.
    await git(root, ["push", "-q", "origin", "main:release"]);
    await git(root, ["switch", "-q", "-c", "hotfix", "origin/release"]);
    const hotfix = await commitFile(root, "hotfix.txt", "fix\n");
    expect(await sync(root, "push")).toMatchObject({ ok: true, error: null });
    expect(await rev(remote, "release")).toBe(hotfix);

    // A branch the app creates tracks nothing until it is pushed.
    expect(
      await checkout(root, { branch: "from-main", create: true, startPoint: "origin/main" }),
    ).toMatchObject({ error: null });
    expect(await git(root, ["for-each-ref", "--format=%(upstream)", "refs/heads/from-main"])).toBe(
      "\n",
    );
  });
  test("a first push goes to the only remote when none is called origin", async () => {
    const { root, remote } = await makeRepo();
    await connect();
    await git(root, ["remote", "rename", "origin", "fork"]);
    await git(root, ["switch", "-q", "-c", "topic"]);
    const head = await commitFile(root, "topic.txt", "topic\n");
    expect(await sync(root, "push")).toMatchObject({ ok: true, error: null });
    expect(await rev(remote, "topic")).toBe(head);

    // With several remotes and no origin, which one to publish to is not ours to guess.
    await git(root, ["remote", "add", "second", remote]);
    await git(root, ["switch", "-q", "-c", "unpublished"]);
    expect(await sync(root, "push")).toMatchObject({
      ok: false,
      error: "Several remotes and none is called origin. Publish this branch from a terminal.",
    });
  });
  test("a push the remote's hook refuses shows what the hook said", async () => {
    const { root, remote } = await makeRepo();
    await connect();
    await hook(remote, "hooks/pre-receive", "echo 'main is protected'\nexit 1");
    await commitFile(root, "local.txt", "local\n");
    const pushed = await sync(root, "push");
    expect(pushed.ok).toBe(false);
    expect(pushed.error).toBe(
      "Push rejected by the remote (pre-receive hook declined).\nmain is protected",
    );
  });
  test("a pull waits for the repository's queue, and its fetch leaves status readable", async () => {
    const { root, remote } = await makeRepo();
    await connect();
    const other = join(root, "..", "other");
    await git(root, ["clone", "-q", remote, other]);
    await commitFile(other, "remote.txt", "remote\n");
    await git(other, ["push", "-q", "origin", "main"]);

    const log = join(root, "..", "order");
    await hook(
      root,
      ".git/hooks/pre-commit",
      `echo start >> "${log}"; sleep 1; echo end >> "${log}"; exit 1`,
    );
    await hook(root, ".git/hooks/post-merge", `echo merge >> "${log}"`);
    await writeFile(join(root, "local.txt"), "local\n");
    await git(root, ["add", "local.txt"]);
    const committing = ask<Extract<GitOutboundMessage, { type: "git.commit.response" }>>({
      type: "git.commit.request",
      requestId: "slow-commit",
      directory: root,
      message: "refused",
    });
    await waitFor(async () => expect(await Bun.file(log).text()).toContain("start"));
    const [pulled] = await Promise.all([sync(root, "pull"), committing]);
    expect(pulled).toMatchObject({ ok: true, error: null });
    expect(await Bun.file(log).text()).toBe("start\nend\nmerge\n");

    // A fetch that takes its time.
    await commitFile(other, "later.txt", "later\n");
    await git(other, ["push", "-q", "origin", "main"]);
    await git(root, ["config", "remote.origin.uploadpack", "sleep 2; git-upload-pack"]);
    let done = false;
    const slow = sync(root, "pull").then((payload) => {
      done = true;
      return payload;
    });
    await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
      type: "git.status.request",
      requestId: "while-fetching",
      directory: root,
    });
    expect(done).toBe(false);
    expect(await slow).toMatchObject({ ok: true, error: null });
    expect(await Bun.file(join(root, "later.txt")).text()).toBe("later\n");
  });
  test("a file name with a tilde or a backslash is taken as written", async () => {
    const { root } = await makeRepo();
    await connect();
    const names = ["~$report.docx", "a\\b.txt"];
    for (const name of names) await writeFile(join(root, name), "content\n");
    expect(await mutate("git.stage.request", root, { paths: names })).toBeNull();
    expect(await git(root, ["diff", "--cached", "--name-only", "-z"])).toBe(
      "a\\b.txt\0~$report.docx\0",
    );
    expect(await mutate("git.unstage.request", root, { paths: names })).toBeNull();
    for (const name of names) {
      expect(
        await mutate("git.discard.request", root, { paths: [name], untracked: true }),
      ).toBeNull();
    }
    expect(await porcelain(root)).toBe("");
  });
  test("a branch that shares a tag's name keeps its own name", async () => {
    const { root, remote } = await makeRepo();
    await connect();
    await git(root, ["switch", "-q", "-c", "v2"]);
    await git(root, ["tag", "v2"]);
    const listed = await ask<Branches>({
      type: "git.branches.request",
      requestId: "tagged",
      directory: root,
    });
    expect(listed.payload.current).toBe("v2");
    expect(listed.payload.branches!.map((branch) => branch.name).sort()).toEqual(["main", "v2"]);
    const head = await commitFile(root, "v2.txt", "two\n");
    expect(await sync(root, "push")).toMatchObject({ ok: true, error: null });
    expect(await rev(remote, "refs/heads/v2")).toBe(head);
    expect(await checkout(root, { branch: "main" })).toMatchObject({ error: null });
    expect(await checkout(root, { branch: "v2" })).toMatchObject({ error: null, branch: "v2" });
    expect(await git(root, ["symbolic-ref", "HEAD"])).toBe("refs/heads/v2\n");
  });
});
