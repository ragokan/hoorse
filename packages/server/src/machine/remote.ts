import { basename } from "node:path";
import { getErrorMessage } from "@hoorse/protocol/error-utils";
import type { MachineEntry, MachineSnapshot, MachineSort } from "@hoorse/protocol/machine";
import { groupProcesses, type ProcessSample } from "./grouping.js";
import { SshSession, spawnSsh } from "./ssh.js";

/** The same ID for a Mac whichever daemon reads it, without sending its hardware UUID. */
export function machineId(hardwareUuid: string): string {
  const uuid = hardwareUuid.replace(/-/g, "").toUpperCase();
  return new Bun.CryptoHasher("sha256")
    .update("hoorse-machine\0" + uuid)
    .digest("hex")
    .slice(0, 32);
}

type RemoteIdentity = Pick<MachineSnapshot, "model" | "cores"> & { id: string };
interface RemoteProcess extends ProcessSample {
  user: bigint;
  system: bigint;
}
type RemoteSample = ReturnType<typeof parseSample>;

function sections(output: string): Map<string, string[]> {
  const result = new Map<string, string[]>();
  let lines: string[] | undefined;
  for (const line of output.split("\n")) {
    if (line.startsWith("@@")) result.set(line.slice(2), (lines = []));
    else if (lines && line.trim()) lines.push(line);
  }
  return result;
}

function sysctls(lines: readonly string[] = []): Map<string, string> {
  return new Map(lines.map((line) => [line.split(":")[0], line.slice(line.indexOf(":") + 2)]));
}

function count(value: string | undefined, what: string): number {
  const number = Number(value);
  if (!value || !Number.isSafeInteger(number) || number < 0)
    throw new Error("Could not read " + what);
  return number;
}

export function parseIdentity(destination: string, output: string): RemoteIdentity {
  const parts = sections(output);
  const system = parts.get("uname")?.[0]?.trim();
  if (system !== "Darwin")
    throw new Error(`Machine reads Macs; ${destination} runs ${system ?? "another OS"}`);
  const uuid = parts.get("uuid")?.[0]?.match(/"IOPlatformUUID" = "([0-9A-Fa-f-]{36})"/)?.[1];
  if (!uuid) throw new Error(`Could not read the hardware UUID of ${destination}`);
  const values = sysctls(parts.get("sysctl"));
  const product = parts.get("product")?.[0]?.match(/"product-name" = <"([^"]+)">/)?.[1];
  return {
    id: machineId(uuid),
    model: product ?? values.get("hw.model") ?? destination,
    cores: count(values.get("hw.logicalcpu"), "the core count"),
  };
}

const UNITS: Record<string, number> = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };

/** top's and sysctl's sizes: "1248K+", "604.25M". */
function size(text: string | undefined, what: string): number {
  const match = text?.match(/^(\d+(?:\.\d+)?)([BKMGT])?[+-]?$/);
  if (!match) throw new Error("Could not read " + what);
  return Math.round(Number(match[1]) * UNITS[match[2] ?? "B"]);
}

/** BSD `ps` CPU time, `minutes:seconds.centiseconds`, in nanoseconds. */
export function cpuTime(text: string): bigint {
  const seconds = text.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  if (!Number.isFinite(seconds)) throw new Error("Could not read process CPU time");
  return BigInt(Math.round(seconds * 100)) * 10_000_000n;
}

// pid, rss, utime, stime, lstart ("Mon Dec  7 16:50:40 2026"), comm
const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\w{3} \w{3}\s+\d+ [\d:]+ \d{4})\s+(.+)$/;

function footprintsOf(top: readonly string[]): Map<number, number> {
  const footprints = new Map<number, number>();
  for (const line of top) {
    const match = line.match(/^\s*(\d+)\s+(\d+(?:\.\d+)?[BKMGT]?[+-]?)\s*$/);
    if (match) footprints.set(Number(match[1]), size(match[2], "a footprint"));
  }
  return footprints;
}

function processes(ps: readonly string[], footprints: ReadonlyMap<number, number>) {
  const result = new Map<number, RemoteProcess>();
  for (const line of ps) {
    const [, pid, rss, userTime, systemTime, started, command] = line.match(PS_LINE) ?? [];
    // libproc can't read a zombie's usage either, so the local read skips them too.
    if (!command || command === "<defunct>") continue;
    const user = cpuTime(userTime);
    const system = cpuTime(systemTime);
    const path = command.startsWith("/") ? command : "";
    result.set(Number(pid), {
      pid: Number(pid),
      name: path ? basename(path) : command,
      path,
      // Start time only tells a reused PID apart; the remote time zone doesn't matter.
      started: BigInt(Date.parse(started) || 0),
      time: user + system,
      user,
      system,
      // top reports the footprint Activity Monitor shows; ps only has the resident size, which
      // stands in for all of a sample's processes when top didn't finish (see `resident`).
      memory: footprints.get(Number(pid)) ?? Number(rss) * 1024,
    });
  }
  return result;
}

function memoryUsage(vm: readonly string[], total: number): MachineSnapshot["memory"] {
  const pageSize = count(vm[0]?.match(/page size of (\d+) bytes/)?.[1], "the page size");
  const pages = new Map(vm.map((line) => [line.split(":")[0], line.match(/(\d+)\.$/)?.[1]]));
  const bytes = (label: string) => count(pages.get(label), label.toLowerCase()) * pageSize;
  // vm_stat's free pages already leave out speculative ones, as Activity Monitor does.
  return {
    total,
    used: Math.max(0, total - bytes("Pages free") - bytes("File-backed pages")),
    wired: bytes("Pages wired down"),
    compressed: bytes("Pages occupied by compressor"),
  };
}

export function parseSample(output: string, at: number) {
  const parts = sections(output);
  const values = sysctls(parts.get("sysctl"));
  const now = count(parts.get("clock")?.[0]?.trim(), "the clock");
  const boot = count(values.get("kern.boottime")?.match(/sec = (\d+)/)?.[1], "the boot time");
  const load = values.get("vm.loadavg")?.match(/([\d.]+) ([\d.]+) ([\d.]+)/);
  if (!load) throw new Error("Could not read the load average");
  const swap = (field: string) =>
    size(values.get("vm.swapusage")?.match(field + " = (\\S+)")?.[1], "swap usage");
  const df = parts.get("df")?.[1]?.trim().split(/\s+/);
  const diskTotal = count(df?.[1], "the data volume") * 1024;
  const diskUsed = Math.min(diskTotal, count(df?.[2], "the data volume") * 1024);
  const memory = count(values.get("hw.memsize"), "the memory size");
  const footprints = footprintsOf(parts.get("top") ?? []);
  return {
    at,
    processes: processes(parts.get("ps") ?? [], footprints),
    // A loaded Mac can leave top's section empty: every process then has its resident size.
    resident: footprints.size === 0,
    load: [
      Number(load[1]),
      Number(load[2]),
      Number(load[3]),
    ] satisfies MachineSnapshot["cpu"]["load"],
    hardware: {
      uptime: Math.max(0, now - boot),
      memory: memoryUsage(parts.get("vm") ?? [], memory),
      disk: { total: diskTotal, used: diskUsed, free: diskTotal - diskUsed },
      swap: { total: swap("total"), used: swap("used") },
    },
  };
}

/** Whole-machine CPU from the processes' own CPU time: no command reports the host's ticks. */
function machineCpu(current: RemoteSample, previous: RemoteSample | undefined, cores: number) {
  const elapsed = previous ? (current.at - previous.at) * 1e6 * cores : 0;
  if (!previous || elapsed <= 0) return { user: null, system: null, total: null };
  let user = 0;
  let system = 0;
  for (const process of current.processes.values()) {
    const before = previous.processes.get(process.pid);
    if (before?.started !== process.started) continue;
    user += Math.max(0, Number(process.user - before.user));
    system += Math.max(0, Number(process.system - before.system));
  }
  const userShare = Math.min(100, (100 * user) / elapsed);
  const systemShare = Math.min(100 - userShare, (100 * system) / elapsed);
  return { user: userShare, system: systemShare, total: userShare + systemShare };
}

export function remoteSnapshot(input: {
  identity: RemoteIdentity;
  current: RemoteSample;
  previous: RemoteSample | undefined;
  sort: MachineSort;
}): MachineSnapshot {
  const { identity, current, previous, sort } = input;
  const { groups, other } = groupProcesses({
    current,
    previous,
    sort,
    timebase: { numer: 1, denom: 1 },
    // LaunchServices is local; a remote extension groups under its own name.
    extensionOwner: () => null,
  });
  return {
    ...current.hardware,
    model: identity.model,
    cores: identity.cores,
    cpu: { ...machineCpu(current, previous, identity.cores), load: current.load },
    // Remote apps show the app's initial: their icons would cost a file copy per bundle.
    groups: groups.map(({ bundle: _bundle, ...group }) => Object.assign(group, { iconKey: null })),
    other,
    ...(current.resident ? { residentMemory: true as const } : {}),
  };
}

interface RemoteMachine {
  session?: SshSession;
  ready?: Promise<RemoteIdentity>;
  // Kept after its session closes, so a list doesn't connect just to name the machine.
  identity?: RemoteIdentity;
  failure?: { reason: string; at: number };
  watchers: Set<object>;
  baselines: WeakMap<object, RemoteSample>;
  sampling?: Promise<RemoteSample>;
  seenAt: number;
  idle?: ReturnType<typeof setTimeout>;
}

const DEFAULTS = {
  spawn: spawnSsh,
  /** Close a session this long after its last read. The app reads every 3 s while watching. */
  idleMs: 10_000,
  timeoutMs: 10_000,
  /** Answer with the last failure to connect, without connecting, for this long. */
  retryMs: 10_000,
  now: () => performance.now(),
};

/**
 * The machines a daemon reads over SSH. A session opens when a client lists or reads the
 * machine, serves every client's reads, and closes when its last reader leaves or goes quiet.
 */
export class RemoteMachines {
  private readonly machines = new Map<string, RemoteMachine>();
  private readonly options: typeof DEFAULTS & { destinations: () => readonly string[] };

  /** `destinations` is read on each list, so a config edit applies without a restart. */
  constructor(options: Partial<typeof DEFAULTS> & { destinations: () => readonly string[] }) {
    this.options = { ...DEFAULTS, ...options };
  }

  async list(): Promise<MachineEntry[]> {
    return Promise.all(
      this.configured().map(async (destination) => {
        const machine = this.machine(destination);
        // A machine that can't be reached now has no ID; its reads say why.
        if (!machine.identity) await this.open(machine, destination).catch(() => undefined);
        this.touch(machine);
        return { id: machine.identity?.id ?? null, name: destination, remote: destination };
      }),
    );
  }

  async snapshot(destination: string, watcher: object, sort: MachineSort) {
    if (!this.machines.has(destination) && !this.configured().includes(destination))
      return { snapshot: null, reason: `${destination} is not one of this host's machines` };
    const machine = this.machine(destination);
    machine.watchers.add(watcher);
    this.touch(machine);
    try {
      const { session, identity } = await this.open(machine, destination);
      const current = await this.sample(machine, session);
      const previous = machine.baselines.get(watcher);
      machine.baselines.set(watcher, current);
      return { snapshot: remoteSnapshot({ identity, current, previous, sort }), reason: null };
    } catch (error) {
      return { snapshot: null, reason: getErrorMessage(error) };
    } finally {
      this.touch(machine);
    }
  }

  /** A client socket went away: close each session it was the last reader of. */
  release(watcher: object): void {
    for (const machine of this.machines.values())
      if (machine.watchers.delete(watcher) && !machine.watchers.size)
        this.closeSession(machine, "No one is watching");
  }

  close(): void {
    for (const machine of this.machines.values()) this.closeSession(machine, "The daemon stopped");
    this.machines.clear();
  }

  private configured(): string[] {
    const destinations = [...new Set(this.options.destinations())];
    for (const [destination, machine] of this.machines)
      if (!destinations.includes(destination)) {
        this.closeSession(machine, `${destination} was removed from this host's machines`);
        this.machines.delete(destination);
      }
    return destinations;
  }

  private machine(destination: string): RemoteMachine {
    const machine = this.machines.get(destination) ?? {
      watchers: new Set(),
      baselines: new WeakMap(),
      seenAt: this.options.now(),
    };
    this.machines.set(destination, machine);
    return machine;
  }

  private sample(machine: RemoteMachine, session: SshSession): Promise<RemoteSample> {
    if (!machine.sampling) {
      const sampling = session
        .request("sample")
        .then((output) => parseSample(output, this.options.now()));
      machine.sampling = sampling;
      const clear = () => {
        if (machine.sampling === sampling) machine.sampling = undefined;
      };
      sampling.then(clear, clear);
    }
    return machine.sampling;
  }

  private async open(machine: RemoteMachine, destination: string) {
    let { session, ready } = machine;
    if (!session?.isOpen || !ready) {
      const { failure } = machine;
      if (failure && this.options.now() - failure.at < this.options.retryMs)
        throw new Error(failure.reason);
      const opened = new SshSession(
        destination,
        this.options.spawn(destination),
        this.options.timeoutMs,
      );
      // A new session starts new CPU baselines: the remote clock and processes moved on.
      machine.baselines = new WeakMap();
      session = machine.session = opened;
      ready = machine.ready = opened
        .request("identity")
        .then((output) => {
          machine.identity = parseIdentity(destination, output);
          machine.failure = undefined;
          return machine.identity;
        })
        .catch((error: Error) => {
          opened.close(error.message);
          // A session we closed ourselves is not a failure to connect.
          if (machine.session === opened)
            machine.failure = { reason: error.message, at: this.options.now() };
          throw error;
        });
    }
    return { session, identity: await ready };
  }

  private touch(machine: RemoteMachine) {
    machine.seenAt = this.options.now();
    if (machine.idle) return;
    this.armIdleTimer(machine);
  }

  private armIdleTimer(machine: RemoteMachine, delayMs = this.options.idleMs) {
    const timeout = setTimeout(() => {
      machine.idle = undefined;
      const idleFor = this.options.now() - machine.seenAt;
      // A read in flight isn't idle: closing under it answered "Idle" for a slow sample.
      if (machine.sampling || idleFor < this.options.idleMs) {
        this.armIdleTimer(
          machine,
          machine.sampling ? this.options.idleMs : this.options.idleMs - idleFor,
        );
        return;
      }
      this.closeSession(machine, "Idle");
    }, delayMs);
    timeout.unref?.();
    machine.idle = timeout;
  }

  private closeSession(machine: RemoteMachine, reason: string) {
    clearTimeout(machine.idle);
    machine.idle = undefined;
    machine.sampling = undefined;
    machine.session?.close(reason);
    machine.session = undefined;
  }
}
