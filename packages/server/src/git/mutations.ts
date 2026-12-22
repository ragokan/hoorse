import { pickRemote } from "hoorse-oc-plugin/src/work/git.js";
import {
  currentBranch,
  type GitResult,
  gitErrorText,
  NETWORK_TIMEOUT_MS,
  resolveRepository,
  runGit,
  safeRepoPath,
} from "./run.js";

function normalizePaths(
  root: string,
  paths: string[] | undefined,
): { paths: string[] } | { error: string } {
  if (!paths || paths.length === 0) return { error: "No paths were given." };
  const safe: string[] = [];
  for (const input of paths) {
    const path = safeRepoPath(root, input);
    if (!path) return { error: "Path is outside the repository." };
    if (!safe.includes(path)) safe.push(path);
  }
  return { paths: safe };
}

function summary(result: { stdout: string; stderr: string }): string | undefined {
  const text = `${result.stdout}\n${result.stderr}`
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("hint:"));
  if (text.length === 0) return undefined;
  return text.slice(-4).join(" · ").slice(0, 500);
}

export async function stagePaths(
  directory: string,
  input: { paths?: string[]; all?: boolean },
): Promise<{ error: string | null }> {
  const found = await resolveRepository(directory);
  if ("error" in found) return { error: found.error };
  const root = found.root;
  if (input.all) {
    // `add -A` would take the files a merge left conflicted, markers and all.
    const unmerged = await runGit(root, ["--no-optional-locks", "ls-files", "--unmerged", "-z"]);
    if (unmerged.code !== 0) return { error: gitErrorText(unmerged, "git add failed") };
    if (unmerged.stdout) {
      return { error: "Resolve the merge conflicts first, then stage each conflicted file." };
    }
    const add = await runGit(root, ["add", "-A"]);
    return { error: add.code === 0 ? null : gitErrorText(add, "git add failed") };
  }
  const checked = normalizePaths(root, input.paths);
  if ("error" in checked) return checked;
  const add = await runGit(root, ["add", "--", ...checked.paths]);
  return { error: add.code === 0 ? null : gitErrorText(add, "git add failed") };
}

/** Unstages `paths`, or everything when null, also before the first commit. Returns the failure. */
async function resetIndex(root: string, paths: string[] | null): Promise<string | null> {
  // No `HEAD` argument: a file of that name would make it ambiguous.
  const reset = await runGit(root, ["reset", "-q", ...(paths ? ["--", ...paths] : [])]);
  return reset.code === 0 ? null : gitErrorText(reset, "git reset failed");
}

export async function unstagePaths(
  directory: string,
  input: { paths?: string[]; all?: boolean },
): Promise<{ error: string | null }> {
  const found = await resolveRepository(directory);
  if ("error" in found) return { error: found.error };
  const root = found.root;
  if (input.all) return { error: await resetIndex(root, null) };
  const checked = normalizePaths(root, input.paths);
  if ("error" in checked) return checked;
  return { error: await resetIndex(root, checked.paths) };
}

/** Porcelain status lines for one literal path, parsed as (code, path) pairs. */
async function statusOf(
  root: string,
  path: string,
): Promise<{ untracked: string[]; tracked: string[]; unmerged: string[] }> {
  const status = await runGit(root, [
    "--no-optional-locks",
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--",
    path,
  ]);
  const entries = status.stdout.split("\0").filter(Boolean);
  const untracked: string[] = [];
  const tracked: string[] = [];
  const unmerged: string[] = [];
  const codes = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.startsWith("?? ")) untracked.push(entry.slice(3));
    else if (entry.startsWith("u ")) unmerged.push(entry.slice(2));
    else if (entry.startsWith("!! ")) continue;
    else if (entry.length > 3) {
      const xy = entry.slice(0, 2);
      const filePath = entry.slice(3);
      if (codes.has(xy)) unmerged.push(filePath);
      else tracked.push(filePath);
      // Renames in porcelain v1 -z carry the original path as the next NUL entry.
      if (xy.includes("R") || xy.includes("C")) i++;
    }
  }
  return { untracked, tracked, unmerged };
}

/**
 * Discards uncommitted changes for explicit paths. The app asks the user first; the daemon never
 * discards a whole tree: paths must be non-empty and stay inside the repository. Staged changes
 * are unstaged first. Tracked files are restored from the index; untracked files are removed with
 * `git clean -fd` only for the given paths and only when the request marks them untracked.
 */
export async function discardPaths(
  directory: string,
  input: { paths: string[]; untracked?: boolean },
): Promise<{ error: string | null }> {
  const found = await resolveRepository(directory);
  if ("error" in found) return { error: found.error };
  const root = found.root;
  const checked = normalizePaths(root, input.paths);
  if ("error" in checked) return checked;
  for (const path of checked.paths) {
    // Read before the index moves: a reset drops the conflict, and with it a resolution by hand.
    if ((await statusOf(root, path)).unmerged.length > 0) {
      return { error: `${path} has unresolved merge conflicts; resolve them first.` };
    }
    const failed = await resetIndex(root, [path]);
    if (failed) return { error: failed };
    const state = await statusOf(root, path);
    if (state.tracked.length > 0) {
      const restore = await runGit(root, ["checkout", "-q", "--", path]);
      if (restore.code !== 0) return { error: gitErrorText(restore, `Could not discard ${path}.`) };
    }
    if (state.untracked.length > 0) {
      if (input.untracked !== true) {
        return { error: `${path} is untracked; confirming removal is required.` };
      }
      // Never -x: ignored build output must stay.
      const clean = await runGit(root, ["clean", "-fd", "-q", "--", ...state.untracked]);
      if (clean.code !== 0) return { error: gitErrorText(clean, `Could not remove ${path}.`) };
    }
    // git leaves submodules and nested repositories as they are and still exits 0.
    const left = await statusOf(root, path);
    if (left.tracked.length > 0 || left.untracked.length > 0) {
      return {
        error: `${path} still has changes. A submodule or a nested repository is discarded from inside it.`,
      };
    }
  }
  return { error: null };
}

export async function commitChanges(
  directory: string,
  input: { message: string; amend?: boolean },
): Promise<{ error: string | null; sha?: string }> {
  const message = input.message.trim();
  if (!message) return { error: "A commit message is required." };
  const found = await resolveRepository(directory);
  if ("error" in found) return { error: found.error };
  const root = found.root;
  const args = ["commit", "-q", "-m", message, ...(input.amend ? ["--amend"] : [])];
  const result = await runGit(root, args, { timeoutMs: NETWORK_TIMEOUT_MS });
  if (result.code !== 0) return { error: gitErrorText(result, "git commit failed") };
  const head = await runGit(root, ["rev-parse", "HEAD"]);
  return { error: null, ...(head.code === 0 ? { sha: head.stdout.trim() } : {}) };
}

export async function checkoutBranch(
  directory: string,
  input: { branch: string; create?: boolean; startPoint?: string },
): Promise<{
  error: string | null;
  branch?: string;
  reason?: "dirty" | "invalid" | "not_found" | null;
}> {
  const found = await resolveRepository(directory);
  if ("error" in found) return { error: found.error, reason: "invalid" };
  const root = found.root;
  const name = input.branch.trim();
  if (!name || name.startsWith("-"))
    return { error: "Enter a valid branch name.", reason: "invalid" };
  const format = await runGit(root, ["check-ref-format", "--branch", name]);
  if (format.code !== 0) return { error: "Enter a valid branch name.", reason: "invalid" };
  if (input.create) {
    // No tracking: a branch started from origin/main must not push to main or refuse to push.
    const args = ["switch", "--no-track", "-c", name];
    if (input.startPoint) {
      const verify = await runGit(root, [
        "rev-parse",
        "--verify",
        "--quiet",
        `${input.startPoint}^{commit}`,
      ]);
      if (verify.code !== 0)
        return { error: `Start point ${input.startPoint} was not found.`, reason: "not_found" };
      args.push(input.startPoint);
    }
    const created = await runGit(root, args);
    if (created.code !== 0) {
      return { error: gitErrorText(created, "git switch failed"), reason: "not_found" };
    }
    return { error: null, branch: name, reason: null };
  }
  const exists = await runGit(root, ["show-ref", "--verify", "--quiet", `refs/heads/${name}`]);
  if (exists.code !== 0) return { error: `Branch ${name} was not found.`, reason: "not_found" };
  const switched = await runGit(root, ["switch", name]);
  if (switched.code !== 0) {
    const status = await runGit(root, ["--no-optional-locks", "status", "--porcelain=v1"]);
    const dirty = status.code === 0 && status.stdout.trim().length > 0;
    const error = gitErrorText(switched, `Could not switch to ${name}.`);
    if (
      dirty &&
      /overwritten|local changes|would be|untracked working tree files/i.test(
        switched.stderr + error,
      )
    ) {
      return {
        error: "Uncommitted changes would be overwritten. Commit them or stash them first.",
        reason: "dirty",
      };
    }
    return { error, reason: dirty && pushedReason(switched.stderr) ? "dirty" : null };
  }
  return { error: null, branch: name, reason: null };
}

function pushedReason(stderr: string): boolean {
  return /would be overwritten|local changes/i.test(stderr);
}

export async function stashAction(
  directory: string,
  input: { action: "push" | "pop"; message?: string },
): Promise<{ error: string | null }> {
  const found = await resolveRepository(directory);
  if ("error" in found) return { error: found.error };
  const root = found.root;
  if (input.action === "push") {
    const message = (input.message ?? "").trim();
    if (message.length > 200) return { error: "Stash message is too long." };
    const args = [
      "stash",
      "push",
      "--include-untracked",
      "-m",
      message || "hoorse: work in progress",
    ];
    const pushed = await runGit(root, args);
    if (pushed.code !== 0) return { error: gitErrorText(pushed, "git stash failed") };
    if (/No local changes to save/i.test(pushed.stdout))
      return { error: "No local changes to stash." };
    return { error: null };
  }
  const popped = await runGit(root, ["stash", "pop", "-q"]);
  if (popped.code !== 0) return { error: gitErrorText(popped, "git stash pop failed") };
  return { error: null };
}

/**
 * A branch started from origin/main has the default branch as its upstream: `push.default` "simple"
 * refuses to push it and "upstream" lands it on main. Such a push goes to the branch's own name and
 * tracks that. Any other differently named upstream is deliberate, and `args` is null.
 */
async function ownNamePush(
  root: string,
  branch: string,
): Promise<{ args: string[] | null } | { error: string }> {
  const config = async (key: string) =>
    (await runGit(root, ["config", "--get", key])).stdout.trim();
  const merge = await config(`branch.${branch}.merge`);
  const remote = await config(`branch.${branch}.remote`);
  if (!remote || remote === "." || merge === `refs/heads/${branch}`) return { args: null };
  // A push to another remote than the upstream's (a fork) already uses the branch's name.
  const pushRemote =
    (await config(`branch.${branch}.pushRemote`)) || (await config("remote.pushDefault")) || remote;
  if (pushRemote !== remote) return { args: null };
  const head = await runGit(root, ["ls-remote", "--symref", remote, "HEAD"], {
    timeoutMs: NETWORK_TIMEOUT_MS,
  });
  if (head.code !== 0) return { error: gitErrorText(head, "git push failed") };
  if (!head.stdout.includes(`ref: ${merge}\tHEAD`)) return { args: null };
  return { args: ["push", "--set-upstream", remote, `HEAD:refs/heads/${branch}`] };
}

/** Why a push failed, from git's report of the refs. */
function pushError(pushed: GitResult): string {
  const text = `${pushed.stderr}\n${pushed.stdout}`;
  // The remote itself refused (a hook, a protected branch): pulling would not help, its words do.
  const refused = /\[remote rejected\][^\n]*?\(([^\n]*)\)[ \t]*$/m.exec(text);
  if (refused) {
    const said = [...text.matchAll(/^remote:(.*)$/gm)]
      .map((line) => line[1].trim())
      .filter(Boolean);
    return [`Push rejected by the remote (${refused[1]}).`, ...said.slice(-6)]
      .join("\n")
      .slice(0, 500);
  }
  if (/\[rejected\]|non-fast-forward|fetch first/.test(text)) {
    return "Push rejected: the remote has commits you do not have. Pull first.";
  }
  if (
    /no configured push destination|does not appear to be a git repository|No such remote/i.test(
      text,
    )
  ) {
    return "No remote is configured for this repository.";
  }
  return gitErrorText(pushed, "git push failed");
}

export async function syncAction(
  directory: string,
  input: { action: "fetch" | "pull" | "push" },
  /** Runs a change to the working tree in the repository's queue. */
  queued: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
): Promise<{ ok: boolean; error: string | null; summary?: string }> {
  const found = await resolveRepository(directory);
  if ("error" in found) return { ok: false, error: found.error };
  const root = found.root;
  const options = { timeoutMs: NETWORK_TIMEOUT_MS };
  if (input.action === "fetch") {
    const fetched = await runGit(root, ["fetch", "--prune"], options);
    if (fetched.code !== 0) return { ok: false, error: gitErrorText(fetched, "git fetch failed") };
    return { ok: true, error: null, ...(summary(fetched) ? { summary: summary(fetched) } : {}) };
  }
  if (input.action === "pull") {
    // The network runs outside the repository's queue, so status stays readable while it is slow.
    const fetched = await runGit(root, ["fetch"], options);
    if (fetched.code !== 0) return { ok: false, error: gitErrorText(fetched, "git pull failed") };
    const pulled = await queued(async () => {
      const upstream = await runGit(root, ["rev-parse", "--symbolic-full-name", "@{u}"]);
      if (upstream.code !== 0) return upstream;
      // Fast-forward only: never create a merge commit behind the user's back. From "." (this
      // repository) nothing is fetched again, and pull's own settings (submodules) still apply.
      return runGit(root, ["pull", "--ff-only", ".", upstream.stdout.trim()], options);
    });
    if (pulled.code !== 0) return { ok: false, error: gitErrorText(pulled, "git pull failed") };
    // stderr is only the local "From ." report.
    const said = summary({ stdout: pulled.stdout, stderr: "" });
    return { ok: true, error: null, ...(said ? { summary: said } : {}) };
  }
  const branchName = await currentBranch(root);
  if (branchName === null) return { ok: false, error: "Cannot push a detached HEAD." };
  const upstream = await runGit(root, [
    "rev-parse",
    "--abbrev-ref",
    "--symbolic-full-name",
    "@{u}",
  ]);
  let args: string[];
  if (upstream.code === 0) {
    const own = await ownNamePush(root, branchName);
    if ("error" in own) return { ok: false, error: own.error };
    args = own.args ?? ["push"];
  } else {
    const listed = await runGit(root, ["remote"]);
    const remotes = listed.stdout.split("\n").filter(Boolean);
    // origin, else the only remote. pickRemote would also take one of several: not to publish to.
    if (remotes.length > 1 && !remotes.includes("origin")) {
      return {
        ok: false,
        error: "Several remotes and none is called origin. Publish this branch from a terminal.",
      };
    }
    // The full ref: a tag of the same name makes the short one ambiguous.
    args = ["push", "--set-upstream", pickRemote(remotes) ?? "origin", `refs/heads/${branchName}`];
  }
  const pushed = await runGit(root, args, options);
  if (pushed.code !== 0) return { ok: false, error: pushError(pushed) };
  return { ok: true, error: null, ...(summary(pushed) ? { summary: summary(pushed) } : {}) };
}
