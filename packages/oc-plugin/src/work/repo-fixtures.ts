// Temporary repositories for work.state tests: a work tree with ahead/behind and uncommitted files,
// a folder of checkouts (including hidden and node_modules folders), and a folder that is not a
// repository. Every git call runs with an isolated config and a synthetic author.
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const AUTHOR_DATE = "2026-01-02T03:04:05Z";

/** The environment every fixture git call uses: no user or system config, fixed identity and dates. */
export function fixtureGitEnv(): Record<string, string> {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Fixture Author",
    GIT_AUTHOR_EMAIL: "author@example.invalid",
    GIT_COMMITTER_NAME: "Fixture Author",
    GIT_COMMITTER_EMAIL: "author@example.invalid",
    GIT_AUTHOR_DATE: AUTHOR_DATE,
    GIT_COMMITTER_DATE: AUTHOR_DATE,
  };
}

/** Run git in `cwd`; throws with stderr on failure. Fixtures only: never used by plugin code. */
export async function fixtureGit(cwd: string, ...args: string[]): Promise<string> {
  const child = Bun.spawn(["git", ...args], {
    cwd,
    env: fixtureGitEnv(),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
  return stdout;
}

export interface FixtureRepoOptions {
  /** Initial branch name. Defaults to "main". */
  branch?: string;
  /** `origin` URL. Defaults to a GitHub https URL for acme/widget. */
  origin?: string;
  /** Subject of the first commit. */
  subject?: string;
}

/** A fresh repository with one commit on `branch`. */
export async function createFixtureRepo(
  root: string,
  name: string,
  options: FixtureRepoOptions = {},
): Promise<string> {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  const branch = options.branch ?? "main";
  await fixtureGit(dir, "init", "-b", branch);
  await fixtureGit(dir, "config", "commit.gpgsign", "false");
  await fixtureGit(dir, "config", "credential.helper", "");
  await writeFile(join(dir, "README.md"), "initial\n");
  await fixtureGit(dir, "add", ".");
  await fixtureGit(dir, "commit", "-m", options.subject ?? "Initial commit");
  if (options.origin) await fixtureGit(dir, "remote", "add", "origin", options.origin);
  return dir;
}

export interface WorkTreeFixture {
  /** The working tree. */
  dir: string;
  /** The GitHub origin URL, acme/widget by default. */
  origin: string;
  /** The local bare repository used to make ahead/behind true. */
  upstream: string;
  branch: string;
}

/**
 * A work tree on `branch` whose upstream is one commit ahead and one commit behind (ahead 1,
 * behind 1), with one modified tracked file and one untracked file. The origin remote is a GitHub
 * URL, so `githubRemote` reads acme/widget without any network access.
 */
export async function createWorkTreeFixture(
  root: string,
  name = "work",
  options: { branch?: string; origin?: string } = {},
): Promise<WorkTreeFixture> {
  const branch = options.branch ?? "feature/card";
  const origin = options.origin ?? "https://github.com/acme/widget.git";
  const upstream = join(root, `${name}-upstream.git`);
  const dir = join(root, name);
  await mkdir(upstream, { recursive: true });
  await fixtureGit(upstream, "init", "--bare", "-b", branch);
  await mkdir(dir, { recursive: true });
  await fixtureGit(dir, "init", "-b", branch);
  await fixtureGit(dir, "config", "commit.gpgsign", "false");
  await fixtureGit(dir, "config", "credential.helper", "");
  await writeFile(join(dir, "README.md"), "initial\n");
  await fixtureGit(dir, "add", ".");
  await fixtureGit(dir, "commit", "-m", "Initial commit");
  await fixtureGit(dir, "remote", "add", "origin", origin);
  await fixtureGit(dir, "remote", "add", "backup", upstream);
  await fixtureGit(dir, "push", "-u", "backup", branch);

  // Another clone pushes one commit to the bare upstream, so this tree falls behind.
  const other = join(root, `${name}-other`);
  await fixtureGit(root, "clone", upstream, other);
  await fixtureGit(other, "config", "commit.gpgsign", "false");
  await fixtureGit(other, "config", "user.name", "Fixture Author");
  await fixtureGit(other, "config", "user.email", "author@example.invalid");
  await writeFile(join(other, "UPSTREAM.md"), "from the other clone\n");
  await fixtureGit(other, "add", ".");
  await fixtureGit(other, "commit", "-m", "Upstream change");
  await fixtureGit(other, "push", "origin", branch);

  // One local commit (ahead), then fetch to learn about the upstream one (behind).
  await writeFile(join(dir, "LOCAL.md"), "local work\nline two\n");
  await fixtureGit(dir, "add", "LOCAL.md");
  await fixtureGit(dir, "commit", "-m", "Local change");
  await fixtureGit(dir, "fetch", "backup");

  // Uncommitted: modify a tracked file (replace its only line: 2 added, 1 removed) and add an
  // untracked file.
  await writeFile(join(dir, "README.md"), "changed\nadded\n");
  await writeFile(join(dir, "draft.md"), "untracked\nfile\n");
  return { dir, origin, upstream, branch };
}

export interface CheckoutsFixture {
  /** The folder that holds the checkouts (not itself a work tree). */
  folder: string;
  /** Checkout with changes (2 changed files). */
  changed: string;
  /** Checkout with one unpushed commit. */
  ahead: string;
  /** Clean checkout whose origin is acme/widget (matches linked refs). */
  linked: string;
  /** Clean checkout with no GitHub origin, listed under "others". */
  clean: string;
  /** A checkout nested two levels deep (group/delta). */
  nested: string;
  /** Checkouts the scan must skip: hidden, node_modules, and deeper than maxDepth. */
  skipped: { hidden: string; modules: string; deep: string };
}

/**
 * A folder holding checkouts: one with changes, one ahead of its upstream, one whose remote is
 * acme/widget, one clean and unrelated, one nested at depth 2, plus hidden, node_modules and
 * depth-3 checkouts the scan never reaches.
 */
export async function createCheckoutsFixture(
  root: string,
  name = "rendair",
): Promise<CheckoutsFixture> {
  const folder = join(root, name);
  await mkdir(folder, { recursive: true });

  const clean = await createFixtureRepo(folder, "clean-one", { subject: "Clean checkout" });
  const linked = await createFixtureRepo(folder, "linked-one", {
    origin: "git@github.com:acme/widget.git",
    subject: "Linked checkout",
  });

  const changed = await createFixtureRepo(folder, "changed-one");
  await writeFile(join(changed, "README.md"), "one\ntwo\n");
  await writeFile(join(changed, "new.txt"), "new file\n");
  await writeFile(join(changed, "other.txt"), "another file\n");

  const aheadRepo = await createFixtureRepo(folder, "ahead-one");
  const bare = join(root, `${name}-ahead-upstream.git`);
  await mkdir(bare, { recursive: true });
  await fixtureGit(bare, "init", "--bare", "-b", "main");
  await fixtureGit(aheadRepo, "remote", "add", "backup", bare);
  await fixtureGit(aheadRepo, "push", "-u", "backup", "main");
  await writeFile(join(aheadRepo, "next.txt"), "next\n");
  await fixtureGit(aheadRepo, "add", "next.txt");
  await fixtureGit(aheadRepo, "commit", "-m", "Unpushed change");

  const nestedParent = join(folder, "group");
  await mkdir(nestedParent, { recursive: true });
  const nested = await createFixtureRepo(nestedParent, "delta", { subject: "Nested checkout" });

  const hiddenParent = join(folder, ".hidden");
  await mkdir(hiddenParent, { recursive: true });
  const hidden = await createFixtureRepo(hiddenParent, "repo", { subject: "Hidden checkout" });

  const modulesParent = join(folder, "node_modules");
  await mkdir(modulesParent, { recursive: true });
  const modules = await createFixtureRepo(modulesParent, "dep", { subject: "Module checkout" });

  const deepParent = join(folder, "group", "deeper");
  await mkdir(deepParent, { recursive: true });
  // Four levels below the folder (group/deeper/inner/leaf): past maxDepth 2.
  const deep = await createFixtureRepo(join(deepParent, "inner"), "leaf", {
    subject: "Too deep",
  });

  return {
    folder,
    changed,
    ahead: aheadRepo,
    linked,
    clean,
    nested,
    skipped: { hidden, modules, deep },
  };
}

/**
 * A fresh temporary root for a fixture set, under the system temp folder. Its real path: macOS's default
 * temp folder is under /var, a link to /private/var, and the work scan reports checkouts by real path.
 */
export async function fixtureRoot(prefix = "work-state-"): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), prefix)));
}

/** A folder that is not a repository and holds no checkouts. */
export async function createPlainFolder(root: string, name = "plain"): Promise<string> {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "notes.txt"), "not a repository\n");
  return dir;
}

export interface WorktreesFixture {
  /** The folder that holds the main repository, three of its linked worktrees and a standalone repository. */
  folder: string;
  main: string;
  /** Linked worktree with an untracked file (1 uncommitted file). */
  dirty: string;
  /** Linked worktree one commit ahead of its upstream. */
  ahead: string;
  /** Clean linked worktree. */
  clean: string;
  standalone: string;
}

/** Add a linked worktree of `main` at `dir` on a new branch. */
export async function addWorktree(main: string, dir: string, branch: string): Promise<string> {
  await fixtureGit(main, "worktree", "add", "-b", branch, dir);
  return dir;
}

/** A main repository with three linked worktrees (dirty, ahead, clean) beside a standalone repository. */
export async function createWorktreesFixture(
  root: string,
  name = "farm",
): Promise<WorktreesFixture> {
  const folder = join(root, name);
  await mkdir(folder, { recursive: true });
  const main = await createFixtureRepo(folder, "main", { subject: "Main repository" });
  const standalone = await createFixtureRepo(folder, "solo", { subject: "Standalone" });
  const bare = join(root, `${name}-upstream.git`);
  await mkdir(bare, { recursive: true });
  await fixtureGit(bare, "init", "--bare", "-b", "main");
  await fixtureGit(main, "remote", "add", "backup", bare);
  const dirty = await addWorktree(main, join(folder, "main-dirty"), "dirty");
  await writeFile(join(dirty, "wip.txt"), "work in progress\n");
  const ahead = await addWorktree(main, join(folder, "main-ahead"), "ahead");
  await fixtureGit(ahead, "push", "-u", "backup", "ahead");
  await writeFile(join(ahead, "next.txt"), "next\n");
  await fixtureGit(ahead, "add", "next.txt");
  await fixtureGit(ahead, "commit", "-m", "Unpushed in a worktree");
  const clean = await addWorktree(main, join(folder, "main-clean"), "clean");
  return { folder, main, dirty, ahead, clean, standalone };
}
