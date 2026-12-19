// The GitHub jobs a pull request can affect, by the inputs the local gate keys them on (JOBS in
// ci-local.ts): `bun scripts/ci-plan.ts` prints `plugin=<bool>` and `app=<bool>` for $GITHUB_OUTPUT.
// A pull request's checkout is its merge commit, so HEAD^1 is the base and the diff is the pull
// request's own. Any other event (a push to main, beta/**, release/** or wp/**, a manual run)
// runs everything: that is what catches a change this graph misses. A failure to plan runs
// everything too.

import { JOBS, reads } from "./ci-local";
import { reach } from "./ci-reach";

/** A GitHub job and the gate jobs it runs the tests of. */
export const GITHUB_JOBS = { plugin: ["plugin-units", "plugin-e2e"], app: ["app"] } as const;
/** What the workflow runs by path and no job's code imports. */
const WORKFLOW = /^(\.github\/|test-utils\/|scripts\/(ci-|bun-version))/;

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

if (import.meta.main) {
  const everything: Plan = { plugin: true, app: true };
  let result = everything;
  try {
    if (process.env.GITHUB_EVENT_NAME === "pull_request") {
      const changed = git(["diff", "--name-only", "--no-renames", "HEAD^1", "HEAD"]);
      result = plan(changed, new Set(git(["ls-files"])), process.cwd());
      console.error(`${changed.length} changed files`);
    }
  } catch (error) {
    console.error(
      `ci-plan: ${error instanceof Error ? error.message : String(error)}; running everything`,
    );
  }
  for (const [name, run] of Object.entries(result)) console.log(`${name}=${run}`);
}
