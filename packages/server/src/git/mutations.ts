import { SWITCH_STASH_PREFIX } from "@hoorse/protocol/git";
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

/** One porcelain v1 record: the index and worktree letters, and a rename's original path. */
interface Change {
  path: string;
  from?: string;
  index: string;
  worktree: string;
}

const UNMERGED = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
/** Letters of a path that side holds and the other does not: new, renamed or copied. */
const NEW_PATH = /[ARC]/;

async function changesAt(
  root: string,
  paths: string[],
): Promise<{ changes: Change[] } | { error: string }> {
  const status = await runGit(root, [
    "--no-optional-locks",
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--find-renames",
    "--",
    ...paths,
  ]);
  if (status.code !== 0) return { error: gitErrorText(status, "git status failed") };
  const entries = status.stdout.split("\0");
  const changes: Change[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    const change: Change = { index: entry[0], worktree: entry[1], path: entry.slice(3) };
    // A rename or copy carries the original path as the next NUL entry.
    if (/[RC]/.test(entry.slice(0, 2))) change.from = entries[++i];
    changes.push(change);
  }
  return { changes };
}

interface DiscardInput {
  paths: string[];
  untracked?: boolean;
  staged?: boolean;
}

/** Why nothing may be discarded yet. Read before the index moves: a reset drops a conflict. */
function discardRefusal(changes: Change[], input: DiscardInput): string | null {
  for (const { path, index, worktree } of changes) {
    if (UNMERGED.has(index + worktree)) {
      return `${path} has unresolved merge conflicts; resolve them first.`;
    }
    const untracked = !input.staged && worktree === "?";
    const added = NEW_PATH.test(input.staged ? index : worktree);
    if ((untracked || added) && input.untracked !== true) {
      return `${path} is ${untracked ? "untracked" : "new"}; confirming removal is required.`;
    }
  }
  return null;
}

interface DiscardPlan {
  restore: string[];
  remove: string[];
  /** `git add -N` files: the index holds an empty file, which restoring would write over the real one. */
  intent: string[];
}

/** What to do with each path's worktree side so that it matches the index. */
function planDiscard(changes: Change[], keep: Set<string>): DiscardPlan {
  const plan: DiscardPlan = { restore: [], remove: [], intent: [] };
  for (const { path, from, worktree } of changes) {
    if (keep.has(path) || worktree === " ") continue;
    if (worktree === "?") plan.remove.push(path);
    else if (NEW_PATH.test(worktree)) {
      plan.intent.push(path);
      plan.remove.push(path);
      if (worktree === "R" && from) plan.restore.push(from);
    } else plan.restore.push(path);
  }
  return plan;
}

async function runDiscard(root: string, plan: DiscardPlan): Promise<string | null> {
  if (plan.intent.length > 0) {
    const failed = await resetIndex(root, plan.intent);
    if (failed) return failed;
  }
  if (plan.restore.length > 0) {
    const restored = await runGit(root, ["checkout", "-q", "--", ...plan.restore]);
    if (restored.code !== 0) return gitErrorText(restored, `Could not discard ${plan.restore[0]}.`);
  }
  if (plan.remove.length > 0) {
    // Never -x: ignored build output must stay.
    const clean = await runGit(root, ["clean", "-fd", "-q", "--", ...plan.remove]);
    if (clean.code !== 0) return gitErrorText(clean, `Could not remove ${plan.remove[0]}.`);
  }
  return null;
}

/**
 * Discards uncommitted changes for explicit paths; the app asks the user first. With `staged` (a
 * file picked under Staged) the paths go back to HEAD, both names for a rename. Without it staged
 * edits stay and the files go back to the index. A file that side does not hold is removed, only
 * when the request says `untracked`. Everything is checked before anything changes.
 */
export async function discardPaths(
  directory: string,
  input: DiscardInput,
): Promise<{ error: string | null }> {
  const found = await resolveRepository(directory);
  if ("error" in found) return { error: found.error };
  const root = found.root;
  const checked = normalizePaths(root, input.paths);
  if ("error" in checked) return checked;
  const { paths } = checked;
  const before = await changesAt(root, paths);
  if ("error" in before) return before;
  const refusal = discardRefusal(before.changes, input);
  if (refusal) return { error: refusal };
  // Untracked before the reset is a file of its own (a name used again after a rename): it stays.
  const keep = new Set(
    input.staged ? before.changes.filter((c) => c.worktree === "?").map((c) => c.path) : [],
  );
  let now = before;
  if (input.staged) {
    const failed = await resetIndex(root, paths);
    if (failed) return { error: failed };
    const reread = await changesAt(root, paths);
    if ("error" in reread) return reread;
    now = reread;
  }
  const plan = planDiscard(now.changes, keep);
  const failed = await runDiscard(root, plan);
  if (failed) return { error: failed };
  // git leaves submodules and nested repositories as they are and still exits 0.
  const after = await changesAt(root, paths);
  if ("error" in after) return after;
  const left = after.changes.find(
    (c) => !keep.has(c.path) && (c.worktree !== " " || (input.staged && c.index !== " ")),
  );
  if (left) {
    return {
      error: `${left.path} still has changes. A submodule or a nested repository is discarded from inside it.`,
    };
  }
  if (
    !input.staged &&
    before.changes.length > 0 &&
    plan.restore.length + plan.remove.length === 0
  ) {
    return { error: `${before.changes[0].path} has only staged changes. Discard it under Staged.` };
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

/** The newest stash "Stash & switch" made on the current branch: its commit id. */
async function switchStash(root: string): Promise<{ error: string | null; entry?: string | null }> {
  const branch = await currentBranch(root);
  if (!branch) return { error: null, entry: null };
  const list = await runGit(root, ["stash", "list", "--format=%H%x00%gs"]);
  if (list.code !== 0) return { error: gitErrorText(list, "git stash failed") };
  // A branch name has no ":", so the prefix is this branch's alone.
  const prefix = `On ${branch}: ${SWITCH_STASH_PREFIX}`;
  const found = list.stdout
    .split("\n")
    .map((line) => line.split("\0"))
    .find(([, subject]) => subject?.startsWith(prefix));
  return { error: null, entry: found?.[0] ?? null };
}

/** Pops one stash by commit id, or the newest without one. */
async function popStash(root: string, entry: string | undefined): Promise<string | null> {
  const args = ["stash", "pop", "-q"];
  if (entry) {
    const list = await runGit(root, ["stash", "list", "--format=%H"]);
    const index = list.stdout.split("\n").indexOf(entry);
    if (index < 0) return "Those stashed changes are no longer in the stash.";
    args.push(`stash@{${index}}`);
  }
  const popped = await runGit(root, args);
  if (popped.code === 0) return null;
  // With conflicts git only says that it kept the entry.
  const unmerged = await runGit(root, ["--no-optional-locks", "ls-files", "--unmerged", "-z"]);
  return unmerged.stdout
    ? "The stashed changes conflict with this branch. Resolve the conflicted files; the stash entry is kept."
    : gitErrorText(popped, "git stash pop failed");
}

export async function stashAction(
  directory: string,
  input: { action: "push" | "pop" | "find"; message?: string; entry?: string },
): Promise<{ error: string | null; entry?: string | null }> {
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
  if (input.action === "find") return switchStash(root);
  return { error: await popStash(root, input.entry) };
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
