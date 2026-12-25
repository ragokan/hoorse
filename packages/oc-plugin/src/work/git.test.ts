import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { githubRemote, parseGithubRemote, runGit } from "./git.js";

let dir: string;
const savedPath = process.env.PATH;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "work-git-"));
});

afterEach(async () => {
  process.env.PATH = savedPath;
  await rm(dir, { recursive: true, force: true });
});

async function repo(name: string, remotes: Record<string, string> = {}) {
  const cwd = join(dir, name);
  await mkdir(cwd, { recursive: true });
  const init = await runGit(["init", "-q"], { cwd });
  expect(init.ok).toBe(true);
  for (const [remote, url] of Object.entries(remotes)) {
    const added = await runGit(["remote", "add", remote, url], { cwd });
    expect(added.ok).toBe(true);
  }
  return cwd;
}

test("runGit runs in a folder and reports failures without throwing", async () => {
  const cwd = await repo("plain");
  const result = await runGit(["rev-parse", "--show-toplevel"], { cwd });
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.stdout.trim()).toContain("plain");

  const outside = await runGit(["status"], { cwd: dir });
  expect(outside.ok).toBe(false);

  const missing = await runGit(["status"], { cwd: join(dir, "nope") });
  expect(missing.ok).toBe(false);
});

test("runGit starts no index preload threads on macOS", async () => {
  const cwd = await repo("preload");
  const result = await runGit(["config", "--get", "core.preloadIndex"], { cwd });
  if (process.platform !== "darwin") return;
  expect(result.ok && result.stdout.trim()).toBe("false");
});

test("runGit returns a failure when git is not on PATH", async () => {
  const cwd = await repo("nogit");
  const empty = join(dir, "empty");
  await mkdir(empty, { recursive: true });
  process.env.PATH = empty;
  const result = await runGit(["status"], { cwd });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.message).toContain("git");
});

test("githubRemote reads https and ssh origin remotes", async () => {
  const https = await repo("https", { origin: "https://github.com/acme/widget.git" });
  expect(await githubRemote(https)).toBe("acme/widget");

  const ssh = await repo("ssh", { origin: "git@github.com:Acme/Widget.git" });
  expect(await githubRemote(ssh)).toBe("Acme/Widget");

  const sshUrl = await repo("sshurl", { origin: "ssh://git@github.com/acme/widget.git" });
  expect(await githubRemote(sshUrl)).toBe("acme/widget");
});

test("githubRemote falls back to the only remote and ignores non-GitHub or missing remotes", async () => {
  const none = await repo("none");
  expect(await githubRemote(none)).toBeNull();

  const only = await repo("only", { upstream: "https://github.com/acme/widget" });
  expect(await githubRemote(only)).toBe("acme/widget");

  const many = await repo("many", {
    upstream: "https://github.com/acme/one",
    mirror: "https://github.com/acme/two",
  });
  expect(await githubRemote(many)).toBeNull();

  const other = await repo("other", { origin: "https://gitlab.com/acme/widget.git" });
  expect(await githubRemote(other)).toBeNull();

  const local = await repo("local", { origin: join(dir, "upstream.git") });
  expect(await githubRemote(local)).toBeNull();

  expect(await githubRemote(join(dir, "not-a-repo"))).toBeNull();
});

test("parseGithubRemote accepts GitHub forms and rejects others", () => {
  expect(parseGithubRemote("https://github.com/owner/repo.git")).toBe("owner/repo");
  expect(parseGithubRemote("git@github.com:owner/repo.git")).toBe("owner/repo");
  expect(parseGithubRemote("git://github.com/owner/repo.git")).toBe("owner/repo");
  expect(parseGithubRemote("https://github.com/owner")).toBeNull();
  expect(parseGithubRemote("git@gitlab.com:owner/repo.git")).toBeNull();
  expect(parseGithubRemote("not a url")).toBeNull();
  expect(parseGithubRemote("https://github.com/owner/repo/extra")).toBeNull();
  expect(parseGithubRemote("")).toBeNull();
});

test("runGit never runs a repository's core.fsmonitor command", async () => {
  const cwd = await repo("monitored");
  const marker = join(dir, "ran");
  const monitor = join(dir, "monitor.sh");
  await writeFile(monitor, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
  await writeFile(join(cwd, "a.txt"), "a\n");
  expect((await runGit(["add", "a.txt"], { cwd })).ok).toBe(true);
  expect((await runGit(["config", "core.fsmonitor", monitor], { cwd })).ok).toBe(true);
  expect((await runGit(["status", "--porcelain"], { cwd })).ok).toBe(true);
  expect(await Bun.file(marker).exists()).toBe(false);
});
