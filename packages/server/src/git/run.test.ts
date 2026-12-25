import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "../../../../test-utils/bun.js";
import { gitErrorText, refusedRootReason, runGit, type GitResult } from "./run.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** Bun reads $HOME once at start, so the guard is exercised in a process that starts with a fake one. */
const PROBE = `
  import { resolveRepository } from "./src/git/run.ts";
  const directories = process.argv.slice(1);
  console.log(JSON.stringify(await Promise.all(directories.map((directory) => resolveRepository(directory)))));
`;

async function git(cwd: string, args: string[]) {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    stdout: "ignore",
    stderr: "pipe",
  });
  const [error, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`git ${args.join(" ")} failed: ${error}`);
}

test("a repository rooted at the home folder or above it is refused, one inside it is not", async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "hoorse-git-home-")));
  roots.push(parent);
  const home = join(parent, "home");
  const project = join(home, "project");
  await mkdir(project, { recursive: true });
  // A repository above home, one at home, and one inside it.
  for (const directory of [parent, home, project]) await git(directory, ["init", "-q"]);

  const child = Bun.spawn([process.execPath, "-e", PROBE, parent, home, project], {
    cwd: join(import.meta.dir, "../.."),
    env: { ...process.env, HOME: home },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(code, stderr).toBe(0);
  expect(JSON.parse(stdout)).toEqual([
    { error: "Refusing to run Git in a folder that contains the home folder." },
    { error: "Refusing to run Git in the home or system folder." },
    { root: project },
  ]);
});

test("a root is refused as a system folder, as home or as an ancestor of home, and kept otherwise", () => {
  const home = "/Users/ann";
  expect(refusedRootReason("/tmp", home)).toBe("system");
  expect(refusedRootReason("/tmp", null)).toBe("system");
  expect(refusedRootReason("/Users/ann", home)).toBe("home");
  expect(refusedRootReason("/Users", home)).toBe("ancestor");
  expect(refusedRootReason("/Users/ann/project", home)).toBeNull();
  expect(refusedRootReason("/Users", null)).toBeNull();
});

test("a git failure reads as its fatal or error line, not the fetch preamble or a hint", () => {
  const failed = (stderr: string, stdout = ""): GitResult => ({
    code: 1,
    stdout,
    stderr,
    truncated: false,
  });
  const text = (result: GitResult) => gitErrorText(result, "fallback");
  // What a diverged `git pull --ff-only` prints.
  expect(
    text(
      failed(
        "From /srv/remote\n   a1b2c3d..e4f5a6b  main -> origin/main\nhint: Diverging branches can't be fast-forwarded\nfatal: Not possible to fast-forward, aborting.\n",
      ),
    ),
  ).toBe("Not possible to fast-forward, aborting.");
  // The first of several: the specific one comes before "Could not read from remote repository".
  expect(
    text(
      failed(
        "fatal: '/nowhere' does not appear to be a git repository\nfatal: Could not read from remote repository.\n",
      ),
    ),
  ).toBe("'/nowhere' does not appear to be a git repository");
  expect(
    text(failed("remote: hook output\nERROR: Repository not found.\nfatal: Could not read\n")),
  ).toBe("Repository not found.");
  // No fatal or error line (a hook's own output): the last lines, without hints.
  expect(
    text(
      failed(
        "The following paths are ignored by one of your .gitignore files:\na.log\nhint: Use -f\n",
      ),
    ),
  ).toBe("The following paths are ignored by one of your .gitignore files:\na.log");
  const hook = [
    "> lint",
    "  12:7  warning",
    ...Array.from({ length: 7 }, (_, i) => `problem ${i}`),
  ];
  expect(text(failed(`husky - pre-commit\n\n${hook.join("\n")}\n`))).toBe(
    hook.slice(-8).join("\n").trim(),
  );
  expect(text(failed("x".repeat(1000)))).toBe("x".repeat(600));
  expect(text(failed("", "nothing to commit, working tree clean\n"))).toBe(
    "nothing to commit, working tree clean",
  );
  expect(text(failed(""))).toBe("fallback");
});

const ISOLATED = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Hoorse Test",
  GIT_AUTHOR_EMAIL: "hoorse-test@example.invalid",
  GIT_COMMITTER_NAME: "Hoorse Test",
  GIT_COMMITTER_EMAIL: "hoorse-test@example.invalid",
};

/** A temporary repository with one hook. */
async function repoWithHook(name: string, script: string): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "hoorse-git-run-")));
  roots.push(root);
  await git(root, ["init", "-q"]);
  await writeFile(join(root, ".git", "hooks", name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return root;
}

const commit = (root: string) =>
  runGit(root, ["commit", "--allow-empty", "-q", "-m", "x"], { timeoutMs: 1_000, env: ISOLATED });

test("a timeout ends a command whose hook is still running, and stops the hook", async () => {
  const root = await repoWithHook("pre-commit", "sleep 30 &\necho $! > child.pid\nwait");
  const result = await commit(root);
  expect(result.code).not.toBe(0);
  expect(gitErrorText(result, "fallback")).toBe("git timed out after 1 s.");
  const child = Number(await Bun.file(join(root, "child.pid")).text());
  await waitFor(() => expect(() => process.kill(child, 0)).toThrow());
  // SIGTERM lets git remove its own lock.
  expect(await Bun.file(join(root, ".git", "index.lock")).exists()).toBe(false);
});

test("output held open by a process git left behind does not hold the result", async () => {
  const root = await repoWithHook("post-commit", "sleep 30 &\necho $! > child.pid");
  const result = await commit(root);
  process.kill(Number(await Bun.file(join(root, "child.pid")).text()), "SIGKILL");
  expect(result.code).toBe(0);
});

test("a quiet read starts no index preload threads on macOS; other commands keep their config", async () => {
  const root = await repoWithHook("pre-commit", "exit 0");
  const preload = async (args: string[]) =>
    (
      await runGit(root, [...args, "config", "--get", "core.preloadIndex"], { env: ISOLATED })
    ).stdout.trim();
  expect(await preload(["--no-optional-locks"])).toBe(process.platform === "darwin" ? "false" : "");
  expect(await preload([])).toBe("");
});

test("a repository's core.fsmonitor command never runs", async () => {
  const root = await repoWithHook("fsmonitor", "touch fsmonitor-ran");
  await writeFile(join(root, "a.txt"), "a\n");
  await git(root, ["add", "a.txt"]);
  await git(root, ["config", "core.fsmonitor", ".git/hooks/fsmonitor"]);
  expect((await runGit(root, ["status", "--porcelain"], { env: ISOLATED })).code).toBe(0);
  expect(await Bun.file(join(root, "fsmonitor-ran")).exists()).toBe(false);
});
