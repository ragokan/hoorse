import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { lstatSync, realpathSync, rmSync } from "node:fs";
import { mkdtemp, rm, stat as statFile } from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { field } from "@hoorse/protocol/guards";
import { readDaemonInstance, stopDaemonInstance } from "@hoorse/server/daemon-control";

// A CLI test leaves nothing it started running, however it ends, and stops nothing else. A failed
// assertion skips the rest of the test, a timeout skips its finally, and `hoorse daemon start`
// detaches its daemon from the CLI that started it. So a test starts every process with
// spawnTestProcess, which gives it a session and process group of its own and records that group,
// and the preload (test-utils/bun-setup.ts) runs cleanUpAfterTest after every test:
// - it kills the recorded groups and every process below the test process;
// - it stops the daemon in each of the test's homes, found by its pid lock, if that daemon started
//   after the test began;
// - it removes the test's directories.
// Homes and directories must lie in the temporary directory. Start what a test needs inside it.

/** Each recorded group's id, its leader's PID, with the clock read before and after the spawn. */
const groups = new Map<number, { from: number; to: number }>();
const daemonHomes = new Set<string>();
const directories = new Set<string>();
/** Shared by a test file: removed when the file ends, interrupted or not (removeWhenFileEnds). */
const fileDirectories = new Set<string>();
const TEMPORARY = realpathSync(tmpdir());
let testBegan = Date.now();
/** Set once an interruption begins: the run stops what it started, so a test starts no more processes. */
let interrupting = false;

/** Run before each test: the cleanup stops only daemons that started after this. */
export function beginTest(): void {
  testBegan = Date.now();
}

/**
 * Spawns a process for the current test, as `spawn` does, as the leader of a new session and process
 * group. The cleanup kills that group with everything still in it.
 */
export function spawnTestProcess(
  command: string,
  args: readonly string[],
  options: Omit<SpawnOptions, "detached"> = {},
): ChildProcess {
  if (interrupting)
    throw new Error(
      `Refusing to start ${command}: the run is being interrupted, and a test starts nothing more`,
    );
  const from = Date.now();
  const child = spawn(command, args, { ...options, detached: true });
  if (child.pid !== undefined) groups.set(child.pid, { from, to: Date.now() });
  return child;
}

export interface ProcessOutput {
  exitCode: number;
  stdout: Buffer;
  stderr: Buffer;
}

/**
 * What `child` printed and how it exited, once it has exited and closed its output. Death by a
 * signal reads as 128 plus the signal's number, as a shell reports it.
 */
export function processOutput(child: ChildProcess): Promise<ProcessOutput> {
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
  return new Promise((settle, reject) => {
    child.once("error", reject);
    child.once("close", (code, killedBy) =>
      settle({
        exitCode: code ?? 128 + (killedBy ? constants.signals[killedBy] : 0),
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      }),
    );
  });
}

/** Whether `path`, followed through every link, lies in the temporary directory. */
function inTemporaryDirectory(path: string): boolean {
  if (!isAbsolute(path)) return false;
  const missing: string[] = [];
  let existing = resolve(path);
  while (!lstatSync(existing, { throwIfNoEntry: false })) {
    missing.unshift(basename(existing));
    existing = dirname(existing);
  }
  try {
    return join(realpathSync(existing), ...missing).startsWith(TEMPORARY + sep);
  } catch {
    // A link to nothing.
    return false;
  }
}

function refuseOutsideTemporaryDirectory(path: string): void {
  if (!inTemporaryDirectory(path))
    throw new Error(`Refusing ${path}: a test's homes and directories lie in ${TEMPORARY}`);
}

/** A home a daemon may run in, whose daemon the cleanup stops. It must lie in the temporary directory. */
export function daemonHome(home: string): void {
  refuseOutsideTemporaryDirectory(home);
  daemonHomes.add(home);
}

/** A new temporary directory, removed after the test; a daemon in it is stopped first. */
export async function testDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  directories.add(directory);
  daemonHomes.add(directory);
  return directory;
}

/** Removed after the test, as `testDirectory`'s are. It must lie in the temporary directory. */
export function removeAfterTest(directory: string): void {
  refuseOutsideTemporaryDirectory(directory);
  directories.add(directory);
}

/**
 * Removed when the test file ends, however it ends. A run that ends on its own emits no process exit event
 * under `bun test`, and a signal ends it without one, so the file's afterAll (test-utils/bun-setup.ts) and the
 * interruption's cleanup remove these. It must lie in the temporary directory.
 */
export function removeWhenFileEnds(directory: string): void {
  refuseOutsideTemporaryDirectory(directory);
  fileDirectories.add(directory);
}

/** Removes what removeWhenFileEnds registered. */
export function removeFileDirectories(): void {
  for (const directory of fileDirectories) {
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch (error) {
      console.error(error);
    }
  }
  fileDirectories.clear();
}

/**
 * Whether a `ps` state is a process that has ended or is ending: Z, awaiting reaping by its parent, or
 * E, trying to exit. macOS answers a signal to a group whose members are all in one of the two with
 * EPERM, and a process in either needs no signal.
 */
export function hasExited(stat: string): boolean {
  return /[ZE]/.test(stat);
}

interface Listed {
  ppid: number;
  pgid: number;
  /** Exited or exiting, not yet reaped by its parent: it needs no signal, and keeps its group's id. */
  zombie: boolean;
  /** When it started, to the second. */
  started: number;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const toSecond = (time: number) => Math.floor(time / 1000) * 1000;

/**
 * Every process but this listing's own `ps`. Its start times are read in UTC: `ps` prints them in its
 * zone, and `bun test` runs in UTC whatever the machine's zone is.
 */
function listProcesses(): Map<number, Listed> {
  const ps = Bun.spawnSync(["/bin/ps", "-A", "-o", "pid=,ppid=,pgid=,stat=,lstart="], {
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
  });
  if (!ps.success) throw new Error(`ps failed: ${ps.stderr.toString()}`);
  const listed = new Map<number, Listed>();
  for (const line of ps.stdout.toString().trim().split("\n")) {
    // "  812     1   812 Ss   Thu Dec  3 07:54:00 2026"
    const [pid, ppid, pgid, stat = "", , month = "", day, time = "", year] = line
      .trim()
      .split(/\s+/);
    const [hours, minutes, seconds] = time.split(":").map(Number);
    const started = Date.UTC(
      Number(year),
      MONTHS.indexOf(month),
      Number(day),
      hours,
      minutes,
      seconds,
    );
    if (!(Number(pid) > 0) || !MONTHS.includes(month) || Number.isNaN(started))
      throw new Error(`Unreadable ps line: ${line}`);
    if (Number(pid) !== ps.pid)
      listed.set(Number(pid), {
        ppid: Number(ppid),
        pgid: Number(pgid),
        zombie: hasExited(stat),
        started,
      });
  }
  return listed;
}

/**
 * The recorded groups that are still the test's. A leader that still runs must have started when it
 * was spawned: another start time means its PID now belongs to another process. Once the leader is
 * gone its id names the group until the last member exits, so the members left are the test's.
 */
function testGroups(listed: Map<number, Listed>): Set<number> {
  const withMembers = new Set([...listed.values()].map((entry) => entry.pgid));
  return new Set(
    [...groups]
      .filter(([pgid, { from, to }]) => {
        const leader = listed.get(pgid);
        if (!leader) return withMembers.has(pgid);
        return leader.started >= toSecond(from) && leader.started <= to;
      })
      .map(([pgid]) => pgid),
  );
}

/** The processes below `root`, through their parents. */
function below(root: number, listed: Map<number, Listed>): number[] {
  const children = new Map<number, number[]>();
  for (const [pid, { ppid }] of listed) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  const found = [...(children.get(root) ?? [])];
  for (const pid of found) found.push(...(children.get(pid) ?? []));
  return found;
}

function signal(target: number, name: NodeJS.Signals): void {
  try {
    process.kill(target, name);
  } catch (error) {
    const code = field(error, "code");
    if (code === "ESRCH") return;
    // macOS refuses to signal a group whose members have all exited and await reaping.
    const live = [...listProcesses().values()].some(
      (entry) => entry.pgid === -target && !entry.zombie,
    );
    if (code === "EPERM" && target < 0 && !live) return;
    throw error;
  }
}

/**
 * Stops, then kills, the test's recorded groups and every process below the test process. Each is
 * stopped until a listing finds none new, so none can start another between a listing and the kill:
 * a CLI caught spawning a daemon that leaves its group has that daemon below it in the next
 * listing. A process that left its group after its parent exited is out of reach, unless it is a
 * daemon in one of the test's homes.
 */
function killWhatTheTestStarted(): void {
  const stoppedGroups = new Set<number>();
  const stopped = new Set<number>();
  for (;;) {
    const listed = listProcesses();
    const own = testGroups(listed);
    const members = [...listed].filter(([, entry]) => own.has(entry.pgid)).map(([pid]) => pid);
    const found = [...below(process.pid, listed), ...members].filter(
      (pid) => pid !== process.pid && !stopped.has(pid) && !listed.get(pid)?.zombie,
    );
    if (found.length === 0) break;
    for (const pid of found) {
      const pgid = listed.get(pid)!.pgid;
      if (own.has(pgid) && !stoppedGroups.has(pgid)) signal(-pgid, "SIGSTOP");
      if (own.has(pgid)) stoppedGroups.add(pgid);
    }
    for (const pid of found) {
      signal(pid, "SIGSTOP");
      stopped.add(pid);
    }
  }
  for (const pgid of stoppedGroups) signal(-pgid, "SIGKILL");
  for (const pid of stopped) signal(pid, "SIGKILL");
  groups.clear();
}

/**
 * Stops the daemon in `home` if its pid lock names a process that started after the test began and
 * by the time the lock was last written. An owner older than the test is named by a stale lock; one
 * younger than the lock took the daemon's PID after the daemon exited. The lock's startedAt can
 * predate its owner: a daemon that relaunched itself hands its successor the launch's startedAt.
 */
async function stopTestDaemon(home: string, began: number): Promise<void> {
  const instance = await readDaemonInstance(home);
  const owner = instance && listProcesses().get(instance.pid);
  if (!instance || !owner || owner.started < toSecond(began)) return;
  const written = await statFile(join(home, "hoorse.pid")).then(
    (lock) => lock.mtimeMs,
    () => null,
  );
  if (written === null || !(owner.started <= written)) return;
  await stopDaemonInstance(home, { instance, force: true, timeoutMs: 5_000, killTimeoutMs: 5_000 });
}

/** Stops what the test started and removes its directories, reporting every step that failed. */
export async function cleanUpAfterTest(): Promise<void> {
  const began = testBegan;
  const homes = [...daemonHomes];
  const removals = [...directories];
  daemonHomes.clear();
  directories.clear();
  const failures: unknown[] = [];
  const attempt = async (step: () => unknown) => {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  };
  await attempt(killWhatTheTestStarted);
  // A daemon `daemon start` detached is in no recorded group, and below nothing once its CLI
  // has exited. Nor is the successor such a daemon starts when it restarts.
  for (const home of homes) await attempt(() => stopTestDaemon(home, began));
  for (const directory of removals)
    await attempt(() => rm(directory, { recursive: true, force: true }));
  if (failures.length > 0)
    throw new AggregateError(failures, "Stopping what the test started failed");
}

/** How long an interrupted run may spend stopping what its test started before it ends anyway. */
const INTERRUPTED_CLEANUP_MS = 30_000;

/**
 * Stops what the running test started when the run is interrupted or exits: its groups are apart
 * from the terminal's foreground group, which Ctrl-C reaches, and from a CI job's group. On Ctrl-C,
 * Bun's parallel coordinator sends each worker SIGTERM. A signal gets the whole cleanup, for at most
 * INTERRUPTED_CLEANUP_MS, and then ends the run as it would have; SIGKILL ends it at once. An exit
 * allows no waiting, so it kills and stops no daemon; it still removes the file's directories.
 * From the signal on, spawnTestProcess starts nothing: a test still running (a poll, say) must not outlive
 * the run.
 */
export function cleanUpOnInterruption(): void {
  const names = ["SIGINT", "SIGTERM"] as const;
  let caught: NodeJS.Signals | undefined;
  const listeners = names.map((name) => {
    const listener = () => {
      // A repeat waits for the cleanup already running: a terminal's Ctrl-C reaches the run and its
      // launcher's group at once, and a launcher like scripts/cached.ts passes it on again.
      if (caught) return;
      caught = name;
      interrupting = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const bound = new Promise<void>((settle) => {
        timer = setTimeout(settle, INTERRUPTED_CLEANUP_MS);
      });
      void Promise.race([
        cleanUpAfterTest().catch((error: unknown) => console.error(error)),
        bound,
      ]).finally(() => {
        clearTimeout(timer);
        removeFileDirectories();
        for (const [index, other] of names.entries())
          process.removeListener(other, listeners[index]);
        process.kill(process.pid, name);
      });
    };
    process.on(name, listener);
    return listener;
  });
  process.once("exit", () => {
    try {
      killWhatTheTestStarted();
    } catch (error) {
      console.error(error);
    }
    removeFileDirectories();
  });
}
