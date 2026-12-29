// What GitHub's CI already proved about a commit: the jobs --github leaves to it (docs/testing.md#github-results).
// A job counts only when every check run of its GitHub job is on the commit, finished, and green: a missing shard,
// a skipped job (the plan left it out) or a run still going covers nothing, and the gate runs the job itself.

export interface CheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string;
}

/**
 * The gate jobs a GitHub job's tests cover, and the check runs that job is: a matrix reports one run per shard,
 * "<name> (i/n)". The oc-plugin job ran as one run before it was sharded.
 */
// prettier-ignore
export const COVERS: readonly { gate: readonly string[]; runs: readonly RegExp[] }[] = [
  { gate: ["plugin-units", "plugin-e2e"], runs: [/^oc-plugin (checks and )?tests/] },
  { gate: ["app"], runs: [/^App check \+ build$/, /^App native harness$/, /^App headless sweep/] },
];

/** The first run's URL when every run of the group is there and green, and every shard it names. */
function green(runs: readonly CheckRun[], name: RegExp) {
  const group = runs.filter((run) => name.test(run.name));
  if (
    !group.length ||
    group.some((run) => run.status !== "completed" || run.conclusion !== "success")
  )
    return undefined;
  const shards = group.flatMap((run) => /\((\d+)\/(\d+)\)$/.exec(run.name)?.slice(1) ?? []);
  const total = Number(shards[1] ?? group.length);
  const seen = new Set(shards.filter((_, index) => index % 2 === 0));
  return !shards.length || seen.size === total ? group[0].html_url : undefined;
}

/** The gate jobs GitHub passed on this commit, with the run that shows it. */
export function covered(runs: readonly CheckRun[]) {
  const jobs = new Map<string, string>();
  for (const { gate, runs: names } of COVERS) {
    const urls = names.map((name) => green(runs, name));
    if (urls.every(Boolean)) for (const job of gate) jobs.set(job, urls[0]!);
  }
  return jobs;
}

/** The commit's check runs from the origin repository, or undefined when GitHub cannot be asked. */
export function checkRuns(gitDir: string, sha: string): CheckRun[] | undefined {
  const git = Bun.spawnSync(["git", "--git-dir", gitDir, "remote", "get-url", "origin"]);
  const repo = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\s*$/.exec(git.stdout.toString())?.[1];
  if (!repo) return undefined;
  const api = Bun.spawnSync(
    [
      "gh",
      "api",
      "--paginate",
      `repos/${repo}/commits/${sha}/check-runs?per_page=100`,
      "--jq",
      ".check_runs[] | {name, status, conclusion, html_url}",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (api.exitCode !== 0) return undefined;
  return api.stdout
    .toString()
    .split("\n")
    .filter(Boolean)
    .map((line): CheckRun => JSON.parse(line));
}
