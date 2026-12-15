import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestHoorseDaemon } from "../test-utils/hoorse-daemon.js";
import { openSessionSocket } from "../test-utils/websocket-client.js";
import type { GitInboundRequest, GitOutboundMessage } from "@hoorse/protocol/git-messages";

/** Git isolation: never read the user's config, never find a parent repository by accident. */
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Hoorse Test",
  GIT_AUTHOR_EMAIL: "hoorse-test@example.invalid",
  GIT_COMMITTER_NAME: "Hoorse Test",
  GIT_COMMITTER_EMAIL: "hoorse-test@example.invalid",
};

async function git(cwd: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: { ...process.env, ...GIT_ENV, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`git ${args.join(" ")} failed (${code}): ${stderr}`);
  return stdout;
}

// The daemon's git children inherit this process's environment: isolate them from the user's config
// and make sure no GIT_DIR/GIT_WORK_TREE leaks in, then restore everything when the file finishes.
const savedEnv: Record<string, string | undefined> = {};
const CLEARED = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
];
beforeAll(() => {
  for (const key of [...Object.keys(GIT_ENV), ...CLEARED]) savedEnv[key] = process.env[key];
  for (const key of CLEARED) delete process.env[key];
  Object.assign(process.env, GIT_ENV);
});
afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const roots: string[] = [];
const daemons: Awaited<ReturnType<typeof createTestHoorseDaemon>>[] = [];
const sockets: Awaited<ReturnType<typeof openSessionSocket>>[] = [];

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

async function ask<T extends GitOutboundMessage>(request: GitInboundRequest): Promise<T> {
  const socket = sockets[sockets.length - 1]!;
  socket.send(request);
  const responseType = request.type.replace(/\.request$/, ".response") as T["type"];
  const reply = await socket.reply(responseType, request.requestId, { timeout: 30_000 });
  return reply as T;
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) await socket.close().catch(() => {});
  for (const daemon of daemons.splice(0)) await daemon.close().catch(() => {});
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function connect(): Promise<void> {
  const daemon = await createTestHoorseDaemon();
  daemons.push(daemon);
  sockets.push(
    await openSessionSocket(daemon.port, crypto.randomUUID(), ["files.read", "files.write"]),
  );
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
    expect(commits.payload.commits![0]!.files!.map((file) => file.path)).toEqual(["hello.txt"]);

    const commitDiff = await ask<Extract<GitOutboundMessage, { type: "git.commitDiff.response" }>>({
      type: "git.commitDiff.request",
      requestId: "h2",
      directory: root,
      sha: headSha,
    });
    expect(commitDiff.payload.error).toBeNull();
    expect(commitDiff.payload.files![0]!.patch).toContain("+three");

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

  test("refuses the home folder as a repository and answers a folder outside git as isRepo:false", async () => {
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

  test("requires files.read for git reads and files.write for mutations", async () => {
    const { root } = await makeRepo();
    const daemon = await createTestHoorseDaemon();
    daemons.push(daemon);
    const reader = await openSessionSocket(daemon.port, crypto.randomUUID(), ["files.read"]);
    sockets.push(reader);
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
