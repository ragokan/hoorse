// usage: bun scripts/ci-local-guard.ts [--join] <command as JSON>
//
// The crash-aware guardian of scripts/ci-local.ts, the same file in Hoorse and opencode-improved.
// It runs a command as the leader of a new process group and stops that group, descendants included,
// when the command exits, on SIGINT, SIGTERM or SIGHUP, and when its own stdin closes. The parent
// holds the other end of that pipe and never writes, so its death, even by SIGKILL, stops the group.
// With --join the command gets a pipe as fd 3 to pass to its own guardians, and the guardian returns
// only once every holder has closed it: whoever waits for the guardian waits for every guarded step.
//
// A guardian's exit is no proof that its processes are gone. Each run has a record beside the gate
// lock, written before the run starts anything: the guardians, their commands and every detached
// fixture register in it (ci-registry.ts). The holder clears the record only once reap() confirms
// every process it names gone, and the next run recovers a record that was not cleared before it
// starts (recoverRuns()).

import * as fs from "node:fs";
import * as path from "node:path";
import {
  REGISTRY,
  START,
  ciCommand,
  exists,
  registered,
  startedAt,
} from "../packages/oc-plugin/test-utils/ci-registry";
import type { Identity } from "../packages/oc-plugin/test-utils/ci-registry";

/** The run-record protocol: a launcher runs only a commit whose runner speaks the same one. */
export const PROTOCOL = 1;
export const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
/** hold()'s exit when an earlier run's processes are not confirmed gone: the launcher stops. */
export const REFUSED = 76;

export function kill(pid: number, signal: NodeJS.Signals | 0) {
  try {
    return process.kill(pid, signal);
  } catch {
    return false;
  }
}

const now = () => performance.now();

/** Test-only: HOORSE_CI_TIME_SCALE scales sleeps and grace periods (guard tests use 0.05). */
export function timeScale(env: NodeJS.ProcessEnv = process.env) {
  const value = Number(env.HOORSE_CI_TIME_SCALE);
  return Number.isFinite(value) && value > 0 ? value : 1;
}
export const scaled = (ms: number) => Math.max(1, Math.round(ms * timeScale()));
export const scaledSleep = (ms: number) => Bun.sleep(scaled(ms));

/** Stops a process group: TERM, then KILL after `grace` seconds, each while it has members. */
async function stopGroup(group: number, grace = 10) {
  for (const [signal, seconds] of [
    ["SIGTERM", grace],
    ["SIGKILL", 10],
  ] as const) {
    if (exists(-group)) kill(-group, signal);
    for (const end = now() + scaled(seconds * 1000); exists(-group) && now() < end;)
      await scaledSleep(100);
  }
}

interface Process extends Identity {
  ppid: number;
  pgid: number;
}

// ps prints start times in the locale's format; jobs and the gate's own processes differ in locale.
const PS_ENV = { PATH: "/usr/bin:/bin:/usr/sbin", LC_ALL: "C" };

/** ps's list of every process: PID, parent, group, state, start time and command. */
function listProcesses() {
  const columns = "pid=,ppid=,pgid=,stat=,lstart=,command=";
  const ps = Bun.spawnSync(["/bin/ps", "-axo", columns], { env: PS_ENV, stderr: "ignore" });
  return ps.exitCode === 0 ? ps.stdout.toString() : undefined;
}

/** Every live process (a zombie is gone) with its parent, group, start time and command. */
function processes(list = listProcesses): Process[] | undefined {
  const all = (list() ?? "")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [pid, ppid, pgid, stat, ...rest] = line.trim().split(/\s+/);
      const [started, command] = [rest.slice(0, 5).join(" "), rest.slice(5).join(" ")];
      return { pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), stat, started, command };
    });
  // A whole list, undefined when ps failed, has this process in it.
  const whole = all.some((p) => p.pid === process.pid);
  return whole ? all.filter((p) => !p.stat?.startsWith("Z")) : undefined;
}

interface ReapOptions {
  /** Seconds from a process's SIGTERM to its SIGKILL. */
  grace?: number;
  /** Seconds, after `grace`, until the processes still alive are given up on. */
  deadline?: number;
  /** The run's record: each process found is kept in its `found` registry. */
  record?: string;
  /** A registered group leader that is already gone still names its group while it has members. */
  departed?: boolean;
  /** Sends a signal and says whether it was delivered; tests pass one that drops some. */
  send?: (pid: number, signal: NodeJS.Signals) => boolean;
  /** Lists processes as `ps -axo pid=,ppid=,pgid=,stat=,lstart=,command=`; tests garble a row. */
  ps?: () => string | undefined;
}

const key = ({ pid, started }: Identity) => `${pid} ${started}`;

/**
 * Finds the run's processes alive now: the registered ones, the rest of the groups they lead and
 * everything they started. A process found once stays the run's by its identity, also after its
 * parent exits and launchd adopts it. A group counts while a known process leads it, then while it
 * keeps members, and is retired once seen empty. With `departed`, a registered leader that is gone
 * when first read still names its group, which the kernel does not reuse while it has members. A
 * pass is undefined when ps failed or a process of the run's has no start time, and not `whole`
 * when a registry could not be read.
 */
function scanner(source: () => Identity[] | undefined, o: ReapOptions) {
  const known = new Map<string, Identity>();
  let groups = new Set<number>();
  return () => {
    const all = processes(o.ps);
    const listed = source();
    if (!all) return undefined;
    const fresh = (listed ?? []).filter((entry) => !known.has(key(entry)));
    for (const entry of fresh) known.set(key(entry), entry);
    const [pids, led] = [new Set(all.map((p) => p.pid)), new Set(all.map((p) => p.pgid))];
    const next = new Set(
      all.filter((p) => p.pid === p.pgid && known.has(key(p))).map((p) => p.pid),
    );
    for (const group of groups) if (led.has(group)) next.add(group);
    if (o.departed)
      for (const { pid, found: seen } of fresh)
        if (!seen && !pids.has(pid) && led.has(pid)) next.add(pid);
    groups = next;
    const ours = new Set(
      all.filter((p) => known.has(key(p)) || groups.has(p.pgid)).map((p) => p.pid),
    );
    for (let size = 0; size !== ours.size;) {
      size = ours.size;
      for (const p of all) if (ours.has(p.ppid)) ours.add(p.pid);
    }
    ours.delete(process.pid);
    // A row of the run's, or with a PID the run's, but without a start time is unknown, never gone.
    const pidsOfRun = new Set([...known.values()].map(({ pid }) => pid));
    const odd = all.some(
      (p) => (ours.has(p.pid) || pidsOfRun.has(p.pid)) && !START.test(p.started),
    );
    if (odd) return undefined;
    const found = all.filter((p) => ours.has(p.pid));
    const discovered = found.filter((p) => !known.has(key(p)));
    for (const p of discovered) known.set(key(p), p);
    if (o.record && discovered.length)
      fs.appendFileSync(path.join(o.record, FOUND), discovered.map((p) => `${key(p)}\n`).join(""));
    return { found, whole: !!listed };
  };
}

/**
 * Stops the run's processes (scanner()) in one loop until settled. Each pass looks for them again,
 * adding new ones; sends SIGTERM to each that has not had it and SIGKILL to each that had it
 * `grace` seconds ago, each after checking its start time again; and ends once a whole pass finds
 * none. A process found late gets the same SIGTERM and SIGKILL as one found first. Using the roots
 * (a working directory or an open file there) is no authority to kill: such a process, an editor or
 * `tail -f` say, is reported and waited for up to `grace` seconds, then left alone, and the run's
 * processes are looked for once more. `clean` only then; after `grace` + `deadline` seconds, or when
 * a registry cannot be read, `left` holds what is not confirmed gone.
 */
export async function reap(
  source: () => Identity[] | undefined,
  roots: readonly string[],
  o: ReapOptions = {},
) {
  const { grace = 5, deadline = 60, send = kill } = o;
  const scan = scanner(source, o);
  const [end, sent] = [now() + scaled((grace + deadline) * 1000), new Map<string, Sent>()];
  let [left, report] = [[] as Identity[], undefined as string[] | undefined];
  for (;;) {
    const pass = scan();
    if (pass) left = pass.found.map(({ pid, started, command }) => ({ pid, started, command }));
    if (pass && !pass.found.length && (report || !pass.whole))
      return { left, strangers: report ?? [], clean: pass.whole };
    if (pass && !pass.found.length) {
      report = await strangers(roots, grace);
      continue;
    }
    if (now() > end) return { left, strangers: report ?? [], clean: false };
    if (pass) signalDue(pass.found, sent, grace, send);
    await scaledSleep(100);
  }
}

/**
 * Registers the group leaders among the descendants of what each registry names. A step's guardian
 * stops the step's group, but a Bun test worker (`bun test --parallel`) or anything else that
 * detaches leads a group of its own. Registered, that group is the job's in reap() also once its
 * leader is gone and launchd has adopted its members (`departed`): nothing links them to the job by
 * then. The orchestrator calls this every few seconds while jobs run; a group made and orphaned
 * between two calls is not seen.
 */
export function adoptGroups(registries: readonly string[], list = listProcesses) {
  const all = processes(list);
  if (!all) return;
  const children = new Map<number, Process[]>();
  for (const p of all) {
    const siblings = children.get(p.ppid);
    if (siblings) siblings.push(p);
    else children.set(p.ppid, [p]);
  }
  for (const registry of registries) {
    const named = registered(registry);
    if (!named) continue;
    const keys = new Set(named.map(key));
    const leaders: Process[] = [];
    const seen = new Set<number>();
    for (const queue = all.filter((p) => keys.has(key(p))); queue.length;) {
      const p = queue.pop()!;
      if (seen.has(p.pid)) continue;
      seen.add(p.pid);
      const below = children.get(p.pid) ?? [];
      leaders.push(...below.filter((c) => c.pid === c.pgid && !keys.has(key(c))));
      queue.push(...below);
    }
    if (leaders.length) fs.appendFileSync(registry, leaders.map((p) => `${key(p)}\n`).join(""));
  }
}

/** Sends each process the signal it is due, after checking its start time again. */
function signalDue(
  found: readonly Identity[],
  sent: Map<string, Sent>,
  grace: number,
  send: (pid: number, signal: NodeJS.Signals) => boolean,
) {
  for (const p of found) {
    const next = due(sent.get(key(p)), grace);
    // A PID can be reused between the scan and the signal.
    if (next && startedAt(p.pid) === p.started && send(p.pid, next))
      sent.set(key(p), [next, now()]);
  }
}

type Sent = [NodeJS.Signals, number];

/** The signal a process is due: SIGTERM first, SIGKILL `grace` seconds after it, then none. */
function due(last: Sent | undefined, grace: number) {
  if (!last) return "SIGTERM";
  return last[0] === "SIGTERM" && now() - last[1] >= scaled(grace * 1000) ? "SIGKILL" : undefined;
}

/** The processes with their working directory or an open file inside one of the roots. */
function using(roots: readonly string[]) {
  if (!roots.length) return [];
  const lsof = Bun.spawnSync(["lsof", "-n", "-P", "-w", "-F", "pn"], { stderr: "ignore" });
  const found = new Set<number>();
  let pid = 0;
  for (const line of lsof.stdout.toString().split("\n"))
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n" && roots.some((root) => `${line.slice(1)}/`.startsWith(`${root}/`)))
      found.add(pid);
  found.delete(process.pid);
  return [...found];
}

/** Someone else's processes using the roots, as `pid command`; waited for up to `grace` seconds. */
async function strangers(roots: readonly string[], grace: number) {
  let others = using(roots);
  const ps = others.length
    ? Bun.spawnSync(["/bin/ps", "-o", "pid=,command=", "-p", others.join(",")], { env: PS_ENV })
    : undefined;
  const found = ps
    ? ps.stdout
        .toString()
        .trim()
        .split("\n")
        .map((line) => line.trim())
    : [];
  for (const until = now() + scaled(grace * 1000); others.length && now() < until;)
    if ((others = using(roots)).length) await scaledSleep(250);
  return found;
}

/** How a report names processes: PID, start time and command. */
export const describe = (identities: readonly Identity[]) =>
  identities.map(({ pid, started, command }) =>
    `${pid} (started ${started}) ${command ?? ""}`.trim(),
  );

// ---------------------------------------------------------------------------------------------
// Run records: <runs>/<id>/ beside the gate lock. record.json names the protocol, the boot and the
// holder. Every *.processes file in it is a registry, created before anything can register in it;
// `registries` lists them, so that one deleted shows. Only the lock's holder creates, recovers or
// clears a record.

/** The registry of what the holder starts, and of what reaps found, in every record. */
export const [HOLDER, FOUND] = ["holder.processes", "found.processes"];

interface RunRecord {
  protocol: number;
  boot: string;
  holder: Identity;
}

/** This boot: a record from another one names only processes that are gone. */
function boot() {
  const sysctl = Bun.spawnSync(["/usr/sbin/sysctl", "-n", "kern.boottime"], { env: PS_ENV });
  return /sec = \d+, usec = \d+/.exec(sysctl.stdout.toString())?.[0];
}

/** Writes the run's record before the run starts anything; returns its directory. */
export function openRun(runs: string) {
  const [started, at] = [startedAt(process.pid), boot()];
  if (!started || !at)
    throw new Error("cannot tell this process's start or the boot for a run record");
  const record: RunRecord = { protocol: PROTOCOL, boot: at, holder: { pid: process.pid, started } };
  const dir = path.join(runs, `${Date.now()}-${process.pid}`);
  fs.mkdirSync(`${dir}.new`, { recursive: true });
  for (const name of [HOLDER, FOUND]) fs.writeFileSync(path.join(`${dir}.new`, name), "");
  fs.writeFileSync(path.join(`${dir}.new`, "registries"), `${HOLDER}\n${FOUND}\n`);
  fs.writeFileSync(path.join(`${dir}.new`, "record.json"), JSON.stringify(record));
  fs.renameSync(`${dir}.new`, dir);
  return dir;
}

/** A new registry in the run's record, listed before anything can register in it. */
export function addRegistry(record: string, name: string) {
  const file = path.join(record, `${name}.processes`);
  fs.writeFileSync(file, "", { flag: "a" });
  fs.appendFileSync(path.join(record, "registries"), `${name}.processes\n`);
  return file;
}

function readRecord(dir: string) {
  try {
    const record: RunRecord = JSON.parse(fs.readFileSync(path.join(dir, "record.json"), "utf8"));
    const { pid, started } = record.holder;
    const valid = record.protocol === PROTOCOL && typeof record.boot === "string";
    return valid && Number.isSafeInteger(pid) && pid > 1 && START.test(started)
      ? record
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Every process the record's registries name: each *.processes file, each one listed and the two
 * every record has. undefined when one of them cannot be read.
 */
function entries(record: string) {
  let names: Set<string>;
  try {
    const listed = fs.readFileSync(path.join(record, "registries"), "utf8").split("\n");
    const files = fs.readdirSync(record).filter((name) => name.endsWith(".processes"));
    names = new Set([HOLDER, FOUND, ...listed, ...files].filter(Boolean));
  } catch {
    return undefined;
  }
  const read = (name: string) =>
    /^[\w.-]+$/.test(name) ? registered(path.join(record, name)) : undefined;
  // What a reap found under a registered process led no group of the run's.
  const lists = [...names].map((name) =>
    read(name)?.map((p) => Object.assign(p, { found: name === FOUND })),
  );
  return lists.every(Boolean) ? lists.flatMap((list) => list!) : undefined;
}

/** Stops every process the run's record names; `clean` once they are confirmed gone. */
export function reapRun(record: string, roots: readonly string[], o: ReapOptions = {}) {
  return reap(() => entries(record), roots, { departed: true, ...o, record });
}

/** Clears a record, out of the way first, so that a half-removed one is never read. */
export function clearRun(record: string) {
  fs.renameSync(record, `${record}.old`);
  fs.rmSync(`${record}.old`, { recursive: true, force: true });
}

/**
 * Settles the records earlier runs did not clear, before a run starts. A record whose holder still
 * runs (its lockf was killed) makes the gate `busy`. Otherwise its processes are stopped with
 * reap()'s loop, and once they are confirmed gone, `tidy` removes what the run left and the record
 * is cleared; a record from an earlier boot is cleared at once. `stuck` names what is not confirmed
 * gone: no run starts beside it.
 */
export async function recoverRuns(
  runs: string,
  o: ReapOptions & { tidy?: (record: string) => void } = {},
) {
  const [stuck, at] = [[] as string[], boot()];
  for (const name of fs.existsSync(runs) ? fs.readdirSync(runs) : []) {
    const dir = path.join(runs, name);
    // A record not yet written, whose holder started nothing, or one being removed.
    if (/\.(new|old)$/.test(name)) fs.rmSync(dir, { recursive: true, force: true });
    if (/\.(new|old)$/.test(name)) continue;
    const record = readRecord(dir);
    if (record && at && record.boot !== at) clearRun(dir);
    if (record && at && record.boot !== at) continue;
    const holder = record && startedAt(record.holder.pid);
    if (record && (holder === undefined || holder === record.holder.started))
      return { busy: record.holder, stuck };
    const source = () => (record ? entries(dir) : undefined);
    // A registered step's group outlives its leader and the holder: its members are the run's.
    const { left, clean } = await reap(source, [], { ...o, record: dir, departed: true });
    if (clean) o.tidy?.(dir);
    if (clean) clearRun(dir);
    else
      stuck.push(
        ...(left.length
          ? describe(left)
          : [`${dir}: its record, a registry or the process list could not be read`]),
      );
  }
  return { busy: undefined, stuck };
}

/** The escape hatch: forgets the records whose holder is gone, signalling nothing. */
export function forgetRuns(runs: string) {
  return (fs.existsSync(runs) ? fs.readdirSync(runs) : []).map((name) => {
    const [dir, record] = [path.join(runs, name), readRecord(path.join(runs, name))];
    if (record && startedAt(record.holder.pid) === record.holder.started)
      return `kept ${name}: its holder ${record.holder.pid} still runs`;
    const named = describe(entries(dir) ?? []);
    fs.rmSync(dir, { recursive: true, force: true });
    return `forgot ${name}${named.length ? `: ${named.join("; ")}` : ""}`;
  });
}

// ---------------------------------------------------------------------------------------------
// The guardian.

/** Starts a command under a guardian of its own; ending the guardian's stdin stops the command. */
export function guarded(
  argv: string[],
  o: { cwd?: string; env?: Record<string, string | undefined>; log?: number; join?: number },
) {
  const guardian = [process.execPath, "--no-env-file", import.meta.path, JSON.stringify(argv)];
  return Bun.spawn(ciCommand(guardian, o.env?.[REGISTRY]), {
    cwd: o.cwd,
    env: o.env,
    stdio: ["pipe", o.log ?? "inherit", o.log ?? "inherit", ...(o.join ? [o.join] : [])],
    detached: true,
  });
}

/**
 * Runs a command, registered in `registry`, until it and its whole group are gone, and with
 * `joined` until every holder of its fd 3 has closed it. It stops the command when its stdin closes,
 * or when `closed` settles: a caller that reads stdin itself (hold()) passes that.
 */
export async function guard(
  argv: string[],
  joined = false,
  grace = 10,
  registry?: string,
  closed?: Promise<unknown>,
) {
  const child = Bun.spawn(ciCommand(argv, registry), {
    stdio: ["ignore", "inherit", "inherit", ...(joined ? (["pipe"] as const) : [])],
    detached: true,
  });
  let stopping: Promise<void> | undefined;
  const stop = () => (stopping ??= stopGroup(child.pid, grace));
  for (const signal of SIGNALS) process.on(signal, stop);
  const stdin = closed ? undefined : Bun.stdin.stream().getReader();
  void (async () => {
    if (stdin) while (!(await stdin.read()).done);
    else await closed;
    await stop();
  })();
  const code = await child.exited;
  await stop();
  const joinFd = child.stdio[3];
  if (joined && typeof joinFd === "number") for await (const _ of Bun.file(joinFd).stream());
  // Nothing of the guardian keeps a caller that goes on (hold()) alive.
  for (const signal of SIGNALS) process.off(signal, stop);
  await stdin?.cancel();
  return code;
}

if (import.meta.main) {
  const joined = process.argv[2] === "--join";
  process.exit(await guard(JSON.parse(process.argv.at(-1)!), joined));
}
