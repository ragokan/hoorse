import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestHoorseDaemon } from "../test-utils/hoorse-daemon.js";
import { openSessionSocket } from "../test-utils/websocket-client.js";
import type { GitInboundRequest, GitOutboundMessage } from "@hoorse/protocol/git-messages";
import { clearRepoDiscoveryCache } from "../../git/repos.js";

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Hoorse Test",
  GIT_AUTHOR_EMAIL: "hoorse-test@example.invalid",
  GIT_COMMITTER_NAME: "Hoorse Test",
  GIT_COMMITTER_EMAIL: "hoorse-test@example.invalid",
};
const savedEnv: Record<string, string | undefined> = {};
const CLEARED = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"];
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

async function git(cwd: string, args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: { ...process.env, ...GIT_ENV },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error("git " + args.join(" ") + " failed (" + code + "): " + stderr);
  return stdout;
}

async function makeRepo(root: string, branch = "main"): Promise<void> {
  await mkdir(root, { recursive: true });
  await git(root, ["init", "-q", "-b", branch]);
  await writeFile(join(root, "a.txt"), "one\n");
  await git(root, ["add", "."]);
  await git(root, ["commit", "-q", "-m", "init"]);
}

const roots: string[] = [];
const daemons: Awaited<ReturnType<typeof createTestHoorseDaemon>>[] = [];
const sockets: Awaited<ReturnType<typeof openSessionSocket>>[] = [];
afterEach(async () => {
  clearRepoDiscoveryCache();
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
async function ask<T extends GitOutboundMessage>(request: GitInboundRequest): Promise<T> {
  const socket = sockets[sockets.length - 1]!;
  socket.send(request);
  const responseType = request.type.replace(/\.request$/, ".response") as T["type"];
  return (await socket.reply(responseType, request.requestId, { timeout: 30_000 })) as T;
}

describe("git.repos discovery", () => {
  test("a parent folder with two nested repos, a plain folder, a submodule and a subfolder of a repo", async () => {
    const parent = await mkdtemp(join(tmpdir(), "hoorse-repos-"));
    roots.push(parent);
    const alpha = join(parent, "alpha");
    const beta = join(parent, "beta");
    const plain = join(parent, "plain");
    const workspace = join(parent, "workspace");
    await makeRepo(alpha);
    await makeRepo(beta);
    await mkdir(join(plain, "inner"), { recursive: true });
    await writeFile(join(plain, "inner", "note.txt"), "hello\n");
    // alpha has one uncommitted tracked change + one untracked file.
    await writeFile(join(alpha, "a.txt"), "one\ntwo\n");
    await writeFile(join(alpha, "new.txt"), "new\n");
    // beta: a hidden folder and node_modules with a repo inside must be skipped.
    await makeRepo(join(beta, ".hidden-repo"));
    await makeRepo(join(beta, "node_modules", "pkg"));
    // workspace: a superproject with a submodule deps/inner (depth 2).
    const inner = await mkdtemp(join(tmpdir(), "hoorse-repos-inner-"));
    roots.push(inner);
    await makeRepo(inner);
    await makeRepo(workspace);
    await writeFile(join(workspace, "readme.txt"), "ws\n");
    await git(workspace, ["add", "."]);
    await git(workspace, ["commit", "-q", "-m", "ws"]);
    await git(workspace, [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      "-q",
      inner,
      "deps/inner",
    ]);
    await git(workspace, ["commit", "-q", "-m", "submodule"]);
    // subfolder of alpha (two levels down) is inside alpha's repo.
    const sub = join(alpha, "src", "deep");
    await mkdir(sub, { recursive: true });
    await writeFile(join(sub, "file.txt"), "x\n");

    await connect();

    // Parent folder: no repo of its own; finds alpha, beta, workspace and its submodule, skips plain and
    // hidden/node_modules repos.
    const parentReply = await ask<Extract<GitOutboundMessage, { type: "git.repos.response" }>>({
      type: "git.repos.request",
      requestId: "p1",
      directory: parent,
    });
    expect(parentReply.payload.error).toBeNull();
    expect(parentReply.payload.truncated).toBe(false);
    const parentRel = (parentReply.payload.repos ?? []).map((repo) => repo.rel).sort();
    expect(parentRel).toEqual(["alpha", "beta", "workspace", "workspace/deps/inner"]);
    const alphaRow = parentReply.payload.repos!.find((repo) => repo.rel === "alpha")!;
    // a.txt modified, new.txt untracked, src/deep/file.txt untracked: 3 uncommitted files.
    expect(alphaRow).toMatchObject({ name: "alpha", branch: "main", detached: false, changed: 3 });
    const innerRow = parentReply.payload.repos!.find(
      (repo) => repo.rel === "workspace/deps/inner",
    )!;
    expect(innerRow.submodule).toBe(true);
    expect(parentReply.payload.repos!.every((repo) => repo.containing === undefined)).toBe(true);

    // Subfolder of a repo: resolves to the containing repo root (plain git upward), containing flag set.
    const subReply = await ask<Extract<GitOutboundMessage, { type: "git.repos.response" }>>({
      type: "git.repos.request",
      requestId: "p2",
      directory: sub,
    });
    expect(subReply.payload.repos).toHaveLength(1);
    expect(subReply.payload.repos![0]).toMatchObject({
      root: await realpath(alpha),
      rel: ".",
      branch: "main",
      containing: true,
    });

    // The nested repo root works directly with the existing RPCs and stays inside that repo.
    const status = await ask<Extract<GitOutboundMessage, { type: "git.status.response" }>>({
      type: "git.status.request",
      requestId: "s1",
      directory: join(parent, "beta"),
    });
    expect(status.payload.isRepo).toBe(true);
    expect(status.payload.branch).toBe("main");
    // Every path is inside beta (the skipped hidden/node_modules folders are untracked entries of beta itself).
    expect(
      (status.payload.files ?? []).every(
        (file) => !file.path.includes("..") && !file.path.startsWith("/"),
      ),
    ).toBe(true);
    const escape = await ask<Extract<GitOutboundMessage, { type: "git.stage.response" }>>({
      type: "git.stage.request",
      requestId: "s2",
      directory: alpha,
      paths: ["../beta/a.txt"],
    });
    expect(escape.payload.error).toContain("outside the repository");

    // Refresh sees a new repo created after the cached scan.
    const gamma = join(parent, "gamma");
    await makeRepo(gamma);
    const cachedReply = await ask<Extract<GitOutboundMessage, { type: "git.repos.response" }>>({
      type: "git.repos.request",
      requestId: "p3",
      directory: parent,
    });
    expect(cachedReply.payload.repos!.some((repo) => repo.rel === "gamma")).toBe(false);
    const freshReply = await ask<Extract<GitOutboundMessage, { type: "git.repos.response" }>>({
      type: "git.repos.request",
      requestId: "p4",
      directory: parent,
      refresh: true,
    });
    expect(freshReply.payload.repos!.some((repo) => repo.rel === "gamma")).toBe(true);
  });

  test("refuses the home folder and system folders and reports a not-a-folder answer as an error", async () => {
    await connect();
    const home = await ask<Extract<GitOutboundMessage, { type: "git.repos.response" }>>({
      type: "git.repos.request",
      requestId: "h1",
      directory: process.env.HOME ?? "/Users/ragokan",
    });
    expect(home.payload.repos).toEqual([]);
    expect(home.payload.error).toContain("Refusing to scan");
    const root = await ask<Extract<GitOutboundMessage, { type: "git.repos.response" }>>({
      type: "git.repos.request",
      requestId: "h2",
      directory: "/",
    });
    expect(root.payload.repos).toEqual([]);
    expect(root.payload.error).toContain("Refusing to scan");
    const missing = await ask<Extract<GitOutboundMessage, { type: "git.repos.response" }>>({
      type: "git.repos.request",
      requestId: "h3",
      directory: "/definitely/not/a/folder/hoorse",
    });
    expect(missing.payload.repos).toEqual([]);
    expect(missing.payload.error).toBeTruthy();
  });

  test("caps the scan at 64 repos with truncated: true", async () => {
    const parent = await mkdtemp(join(tmpdir(), "hoorse-repos-cap-"));
    roots.push(parent);
    // 66 repos at depth 1 exceeds the 64 cap.
    for (let i = 0; i < 66; i++) {
      const dir = join(parent, "repo-" + String(i).padStart(2, "0"));
      await mkdir(dir, { recursive: true });
      await git(dir, ["init", "-q", "-b", "main"]);
    }
    await connect();
    const reply = await ask<Extract<GitOutboundMessage, { type: "git.repos.response" }>>({
      type: "git.repos.request",
      requestId: "c1",
      directory: parent,
    });
    expect(reply.payload.repos!.length).toBeLessThanOrEqual(64);
    expect(reply.payload.truncated).toBe(true);
  });

  test("caps the nested walk at 2000 directories visited and marks truncated", async () => {
    const parent = await mkdtemp(join(tmpdir(), "hoorse-repos-visited-"));
    roots.push(parent);
    // 2100 plain folders at depth 1 (no repositories): the walk visits the root and 1999 children,
    // hits REPO_SCAN.maxVisited and stops before the rest.
    await Promise.all(
      Array.from({ length: 2100 }, (_, i) =>
        mkdir(join(parent, "d-" + String(i).padStart(4, "0"))),
      ),
    );
    await connect();
    const reply = await ask<Extract<GitOutboundMessage, { type: "git.repos.response" }>>({
      type: "git.repos.request",
      requestId: "v1",
      directory: parent,
    });
    expect(reply.payload.error).toBeNull();
    expect(reply.payload.repos).toEqual([]);
    expect(reply.payload.truncated).toBe(true);
  });

  test("a small folder under the cap is not truncated", async () => {
    const parent = await mkdtemp(join(tmpdir(), "hoorse-repos-small-"));
    roots.push(parent);
    await mkdir(join(parent, "a", "b"), { recursive: true });
    await makeRepo(join(parent, "one"));
    await connect();
    const reply = await ask<Extract<GitOutboundMessage, { type: "git.repos.response" }>>({
      type: "git.repos.request",
      requestId: "v2",
      directory: parent,
    });
    expect(reply.payload.repos!.map((repo) => repo.rel)).toEqual(["one"]);
    expect(reply.payload.truncated).toBe(false);
  });

  test("an ancestor of the home folder is refused as a scan root", async () => {
    const ancestor = await mkdtemp(join(tmpdir(), "hoorse-repos-ancestor-"));
    roots.push(ancestor);
    const home = join(ancestor, "home");
    await mkdir(home, { recursive: true });
    await makeRepo(join(home, "code", "alpha"));
    const savedHome = process.env.HOME;
    process.env.HOME = home;
    try {
      await connect();
      const reply = await ask<Extract<GitOutboundMessage, { type: "git.repos.response" }>>({
        type: "git.repos.request",
        requestId: "a1",
        directory: ancestor,
      });
      expect(reply.payload.repos).toEqual([]);
      expect(reply.payload.error).toContain("Refusing to scan");
      // The home folder itself is refused too.
      const atHome = await ask<Extract<GitOutboundMessage, { type: "git.repos.response" }>>({
        type: "git.repos.request",
        requestId: "a2",
        directory: home,
      });
      expect(atHome.payload.repos).toEqual([]);
      expect(atHome.payload.error).toContain("Refusing to scan");
    } finally {
      if (savedHome === undefined) delete process.env.HOME;
      else process.env.HOME = savedHome;
    }
  });

  test("a dotfiles repository rooted at home is not the work tree; checkouts below the folder are found", async () => {
    const home = await mkdtemp(join(tmpdir(), "hoorse-repos-dotfiles-"));
    roots.push(home);
    // A repository at HOME (a dotfiles repo tracked at the top level) ...
    await makeRepo(home);
    await writeFile(join(home, "dotfiles-note.txt"), "tracked at home\n");
    await git(home, ["add", "."]);
    await git(home, ["commit", "-q", "-m", "dotfiles"]);
    // ... with a folder of checkouts inside it.
    const workspace = join(home, "code");
    await makeRepo(join(workspace, "alpha"));
    await makeRepo(join(workspace, "beta"));
    const savedHome = process.env.HOME;
    process.env.HOME = home;
    try {
      await connect();
      const reply = await ask<Extract<GitOutboundMessage, { type: "git.repos.response" }>>({
        type: "git.repos.request",
        requestId: "d1",
        directory: workspace,
      });
      expect(reply.payload.error).toBeNull();
      // The home-level repo is not listed as the containing repository; both checkouts are.
      expect(reply.payload.repos!.map((repo) => repo.rel).sort()).toEqual(["alpha", "beta"]);
      expect(reply.payload.repos!.every((repo) => repo.containing === undefined)).toBe(true);
    } finally {
      if (savedHome === undefined) delete process.env.HOME;
      else process.env.HOME = savedHome;
    }
  });

  test("git.repos is a read and needs only files.read", async () => {
    const parent = await mkdtemp(join(tmpdir(), "hoorse-repos-perm-"));
    roots.push(parent);
    await makeRepo(join(parent, "one"));
    const daemon = await createTestHoorseDaemon();
    daemons.push(daemon);
    const reader = await openSessionSocket(daemon.port, crypto.randomUUID(), ["files.read"]);
    sockets.push(reader);
    reader.send({ type: "git.repos.request", requestId: "r1", directory: parent });
    const reply = (await reader.reply("git.repos.response", "r1", { timeout: 10_000 })) as Extract<
      GitOutboundMessage,
      { type: "git.repos.response" }
    >;
    expect(reply.payload.repos!.map((repo) => repo.rel)).toEqual(["one"]);
  });
});
