// The GitHub jobs a change can affect, by the inputs the local gate keys them on (JOBS in
// ci-local.ts): `bun scripts/ci-plan.ts` prints `plugin=<bool>` and `app=<bool>` for $GITHUB_OUTPUT.
// A pull request's checkout is its merge commit, so HEAD^1 is the base and the diff is the pull
// request's own. A push (main, beta/**, release/**, wp/**) is compared with the newest commit at or below it that
// this workflow passed on a push, whatever its branch: a branch merged by fast-forward runs nothing twice. With no such
// commit, on a manual run, and when planning fails, everything runs.

import { JOBS, reads } from "./ci-local";
import { reach } from "./ci-reach";

/** A GitHub job and the gate jobs it runs the tests of. */
export const GITHUB_JOBS = { plugin: ["plugin-units", "plugin-e2e"], app: ["app"] } as const;
/** What the workflow runs by path and no job's code imports. This planner is not among them: it tests nothing. */
export const WORKFLOW =
  /^(\.github\/|test-utils\/opencode-binary\.ts$|scripts\/(ci-private-deps\.sh|bun-version\.txt)$)/;

export type Plan = Record<keyof typeof GITHUB_JOBS, boolean>;

/**
 * Each GitHub job runs when a changed file is one the gate's jobs read, one their code reaches outside
 * their paths (ci-reach.ts), or one the workflow runs by path. `tracked` and `tree` are the checkout.
 */
export function plan(changed: readonly string[], tracked: ReadonlySet<string>, tree: string): Plan {
  const affected = (jobs: readonly string[]) => {
    const inputs = jobs.flatMap((job) => {
      const found = JOBS.find((each) => each.name === job)?.inputs;
      if (found === undefined || typeof found === "string")
        throw new Error(`${job} has no path inputs`);
      return found;
    });
    const seeds = [...tracked].filter((path) => reads(path, inputs));
    const reached = reach(tree, tracked, seeds);
    return changed.some((path) => reads(path, inputs) || reached.has(path) || WORKFLOW.test(path));
  };
  return { plugin: affected(GITHUB_JOBS.plugin), app: affected(GITHUB_JOBS.app) };
}

function git(args: string[]) {
  const run = Bun.spawnSync(["git", ...args], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString().trim()}`);
  return run.stdout.toString().split("\n").filter(Boolean);
}

/** The newest commit of `history` (newest first) among the `passed` ones. */
export function newestPassed(history: readonly string[], passed: ReadonlySet<string>) {
  return history.find((commit) => passed.has(commit));
}

/** The commits this workflow passed on a push: only the repository's own branches, never a fork's. */
function passedPushes(): Set<string> {
  const runs = `repos/${process.env.GITHUB_REPOSITORY}/actions/workflows/ci.yml/runs?event=push&status=success&per_page=100`;
  const run = Bun.spawnSync(["gh", "api", runs, "--jq", ".workflow_runs[].head_sha"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (run.exitCode !== 0) throw new Error(`gh api: ${run.stderr.toString().trim()}`);
  return new Set(run.stdout.toString().split("\n").filter(Boolean));
}

/** What the checkout is compared with, or undefined to run everything. */
function base(event: string | undefined) {
  if (event === "pull_request") return "HEAD^1";
  if (event === "push")
    return newestPassed(git(["rev-list", "-n", "1000", "HEAD"]), passedPushes());
  return undefined;
}

if (import.meta.main) {
  const everything: Plan = { plugin: true, app: true };
  let result = everything;
  try {
    const from = base(process.env.GITHUB_EVENT_NAME);
    if (from) {
      const changed = git(["diff", "--name-only", "--no-renames", from, "HEAD"]);
      result = plan(changed, new Set(git(["ls-files"])), process.cwd());
      console.error(`${changed.length} files changed since ${from}`);
    }
  } catch (error) {
    console.error(
      `ci-plan: ${error instanceof Error ? error.message : String(error)}; running everything`,
    );
  }
  for (const [name, run] of Object.entries(result)) console.log(`${name}=${run}`);
}
