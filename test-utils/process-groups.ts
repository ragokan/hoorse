// A test that starts a shell starts it as the leader of a new process group (`detached: true`):
// everything the shell forks stays in that group, so killing the group leaves nothing behind when
// the test fails or times out. Bun's own timeout signals only the process it spawned, and an
// orphaned release-script fixture once forked for hours after it (docs/testing.md#job-isolation).
//
// Children are started with Bun.spawn rather than node:child_process's spawn: under bun test on
// macOS the latter can emit "exit" and "close" before spawn() returns, so a listener attached
// right after spawn() never fires and awaiting the run hangs (oven-sh/bun#45483). Bun.spawn's
// exited promise is already settled by then, so it cannot lose the exit.

const tracked = new Map<number, Promise<void>>();

/** Records a child spawned with `detached: true`; killGroups() kills its group. */
export function track(child: Bun.Subprocess): Promise<number> {
  const exited = child.exited;
  tracked.set(
    child.pid,
    exited.then(() => undefined),
  );
  return exited;
}

/** The processes in these groups, one `pid pgid command` line each. */
export function groupMembers(pgids: number[]): string[] {
  const { stdout } = Bun.spawnSync(["/bin/ps", "-axo", "pid=,pgid=,command="], {
    stdout: "pipe",
  });
  return stdout
    .toString()
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => pgids.includes(Number(line.split(/\s+/)[1])));
}

/**
 * Signals each group that still has members. A group ID stays reserved while a member lives; once
 * the group empties, the ID may name an unrelated group, which must never be signalled.
 */
function signalGroups(pgids: number[], signal: NodeJS.Signals): void {
  const live = new Set(groupMembers(pgids).map((line) => Number(line.split(/\s+/)[1])));
  for (const pgid of pgids.filter((id) => live.has(id))) {
    try {
      process.kill(-pgid, signal);
    } catch {
      // The group emptied since.
    }
  }
}

/** Waits up to `ms` for the groups to empty and returns whatever is still in them. */
async function emptied(pgids: number[], ms = 2000): Promise<string[]> {
  let members = groupMembers(pgids);
  for (const deadline = Date.now() + ms; members.length > 0 && Date.now() < deadline;) {
    await Bun.sleep(50);
    members = groupMembers(pgids);
  }
  return members;
}

/** Kills every tracked group, TERM and then KILL, and returns what survived. Call it in afterEach. */
export async function killGroups(): Promise<string[]> {
  const owned = [...tracked];
  tracked.clear();
  const pgids = owned.map(([pgid]) => pgid);
  signalGroups(pgids, "SIGTERM");
  const force = setTimeout(() => signalGroups(pgids, "SIGKILL"), 1000);
  try {
    await Promise.all(owned.map(([, exited]) => exited));
  } finally {
    clearTimeout(force);
    signalGroups(pgids, "SIGKILL");
  }
  return emptied(pgids);
}

interface GroupRun {
  pid: number;
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs `argv` as the leader of a new process group and waits for it to close. The group is killed
 * after `timeoutMs`, and the run fails if anything in the group outlives the leader.
 */
export async function runGroup(
  argv: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<GroupRun> {
  const child = Bun.spawn(argv, {
    cwd: options.cwd,
    env: options.env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const pgid = child.pid;
  const stdout = new Response(child.stdout).text();
  const stderr = new Response(child.stderr).text();
  // track() returns child.exited, awaited below.
  void track(child);
  let force: ReturnType<typeof setTimeout> | undefined;
  const timeout = setTimeout(() => {
    signalGroups([pgid], "SIGTERM");
    force = setTimeout(() => signalGroups([pgid], "SIGKILL"), 1000);
  }, options.timeoutMs ?? 20_000);
  let status: number | null;
  let signal: NodeJS.Signals | null;
  try {
    // The exit settles first, but the pipes drain only once the group is gone; awaiting them
    // leaves nothing unread when the group is reaped.
    await child.exited;
    [status, signal] = [
      child.exitCode,
      typeof child.signalCode === "number" ? null : child.signalCode,
    ];
    await Promise.all([stdout, stderr]);
  } finally {
    clearTimeout(timeout);
    clearTimeout(force);
  }
  const survivors = await emptied([pgid], 500);
  signalGroups([pgid], "SIGKILL");
  if (survivors.length > 0) {
    throw new Error(`${argv.join(" ")} left processes running:\n${survivors.join("\n")}`);
  }
  return { pid: pgid, status, signal, stdout: await stdout, stderr: await stderr };
}
