import { homedir } from "node:os";
import { basename, dirname } from "node:path";
import type { MachineGroup, MachineSnapshot, MachineSort } from "@hoorse/protocol/machine";

export interface ProcessSample {
  pid: number;
  name: string;
  path: string;
  started: bigint;
  time: bigint;
  memory: number;
}

export interface CpuTicks {
  user: number;
  system: number;
  idle: number;
  nice: number;
}
interface ProcessBaseline {
  at: number;
  processes: Map<number, ProcessSample>;
}
export interface CpuBaseline extends ProcessBaseline {
  ticks: CpuTicks;
}

export function cpuDelta(current: CpuTicks, previous: CpuTicks | undefined) {
  if (!previous) return { user: null, system: null, total: null };
  // HOST_CPU_LOAD_INFO exposes 32-bit counters; subtraction must survive wraparound.
  const userTicks = ((current.user - previous.user) >>> 0) + ((current.nice - previous.nice) >>> 0);
  const systemTicks = (current.system - previous.system) >>> 0;
  const idleTicks = (current.idle - previous.idle) >>> 0;
  const elapsed = userTicks + systemTicks + idleTicks;
  if (!elapsed) return { user: null, system: null, total: null };
  const user = (100 * userTicks) / elapsed;
  const system = (100 * systemTicks) / elapsed;
  return { user, system, total: user + system };
}

export interface MachTimebase {
  numer: number;
  denom: number;
}

export function processCpu(
  current: ProcessSample,
  previous: ProcessSample | undefined,
  elapsed: number,
  timebase: MachTimebase,
) {
  if (
    !previous ||
    previous.started !== current.started ||
    elapsed <= 0 ||
    current.time < previous.time
  )
    return null;
  // proc_pid_rusage reports Mach absolute ticks, not nanoseconds on Apple Silicon.
  const nanos = (Number(current.time - previous.time) * timebase.numer) / timebase.denom;
  return nanos / (elapsed * 10_000);
}

interface Identity {
  id: string;
  name: string;
  bundle: string | null;
}
const system = { id: "system", name: "macOS (system)", bundle: null };

function appBundle(path: string): string | null {
  return path.match(/^(\/.*?\.app)\//is)?.[1] ?? null;
}

function alias(name: string): Identity | null {
  const id = name.toLowerCase();
  if (id === "hoorse") return { id, name: "Hoorse", bundle: null };
  if (
    id === "opencode" ||
    id === "opencode-bin" ||
    id === "opencode-pty" ||
    id === "opencode-improved" ||
    id === "oci" ||
    id === "cc-proxy"
  )
    return { id: "opencode", name: "OpenCode", bundle: null };
  if (id === "claude" || id === "claude code")
    return { id: "claude code", name: "Claude Code", bundle: null };
  return null;
}

const bundleIds = new Map<string, string>();
function bundleId(bundle: string): string {
  // The wire needs a stable ID, not the executable or bundle path.
  let id = bundleIds.get(bundle);
  if (!id) {
    id = "bundle:" + new Bun.CryptoHasher("sha256").update(bundle).digest("hex");
    bundleIds.set(bundle, id);
  }
  return id;
}

function bundleIdentity(bundle: string): Identity {
  const name = basename(bundle).slice(0, -4);
  const product = alias(name);
  return product ? { ...product, bundle } : { id: bundleId(bundle), name, bundle };
}

function ownerSuffix(name: string): string | undefined {
  return name.match(/\(([^()]+)\)$/)?.[1].trim() || undefined;
}

export function processIdentity(
  process: Pick<ProcessSample, "name" | "path">,
  extensionOwner: (id: string) => string | null,
): Identity | null {
  const { path, name } = process;
  const embedded = appBundle(path);
  if (embedded) return bundleIdentity(embedded);
  const product = alias(name) ?? (/\/claude\/versions\/[^/]+$/.test(path) ? alias("claude") : null);
  if (product) return product;
  const isSystemName = /^(kernel_task|launchd|WindowServer)$/i.test(name);
  const isSystemPath = /^\/(System|usr\/libexec|usr\/sbin|sbin|usr\/bin)\//.test(path);
  if (isSystemName || isSystemPath) return system;
  const bundle = extensionBundle(path, extensionOwner);
  return bundle ? bundleIdentity(bundle) : null;
}

function extensionBundle(path: string, lookup: (id: string) => string | null): string | null {
  const id = path.match(/\/([^/]+)\.(?:systemextension|appex)(?:\/|$)/)?.[1];
  return id ? lookup(id) : null;
}

function addCpu(a: number | null, b: number | null): number | null {
  if (a === null && b === null) return null;
  return (a ?? 0) + (b ?? 0);
}

interface AppGroup extends Omit<MachineGroup, "iconKey"> {
  bundle: string | null;
}
interface GroupInput {
  current: ProcessBaseline;
  previous: ProcessBaseline | undefined;
  sort: MachineSort;
  timebase: MachTimebase;
  extensionOwner: (id: string) => string | null;
}

// An install root alone is not evidence that a helper belongs to one of its apps.
const sharedInstallRoots = new Set([
  "/",
  "/applications",
  "/applications/utilities",
  "/library",
  "/system",
  "/system/applications",
  "/system/applications/utilities",
  "/system/library",
  "/opt",
  "/opt/homebrew",
  "/usr",
  "/usr/local",
  "/volumes",
  "/tmp",
  "/var",
  "/private/tmp",
  "/private/var",
]);
const userInstallRoot = /^\/(?:users|home)(?:\/[^/]+(?:\/applications(?:\/utilities)?)?)?$/;
const mountedVolume = /^\/(?:system\/volumes\/data|volumes\/[^/]+)(?=\/|$)/;
const home = homedir().toLowerCase();

function isSharedInstallRoot(path: string): boolean {
  const normalized = path.toLowerCase();
  const unmounted = normalized.replace(mountedVolume, "") || "/";
  return (
    normalized === home ||
    normalized === home + "/applications" ||
    normalized === home + "/applications/utilities" ||
    sharedInstallRoots.has(unmounted) ||
    userInstallRoot.test(unmounted)
  );
}

function bundleProximity(path: string, bundle: string | null): number {
  if (!bundle || !path.startsWith("/")) return 0;
  const vendor = dirname(bundle);
  return !isSharedInstallRoot(vendor) && path.startsWith(vendor + "/") ? vendor.length : 0;
}

function suffixGroup(path: string, matches: AppGroup[] | undefined): AppGroup | undefined {
  if (!matches || matches.length === 1) return matches?.[0];
  let nearest: AppGroup | undefined;
  let bestScore = 0;
  for (const group of matches) {
    const score = bundleProximity(path, group.bundle);
    if (score > bestScore) {
      bestScore = score;
      nearest = group;
    } else if (score === bestScore) {
      nearest = undefined;
    }
  }
  return nearest;
}

export function groupProcesses({ current, previous, sort, timebase, extensionOwner }: GroupInput): {
  groups: AppGroup[];
  other: MachineSnapshot["other"];
} {
  const entries = new Map<string, AppGroup>();
  const elapsed = previous ? current.at - previous.at : 0;
  function add(process: ProcessSample, { id, name, bundle }: Identity) {
    let group = entries.get(id);
    if (!group) {
      group = { id, name, bundle, processCount: 0, cpu: null, memory: 0, processes: [] };
      entries.set(id, group);
    }
    group.bundle ??= bundle;
    const { pid, memory } = process;
    const cpu = processCpu(process, previous?.processes.get(pid), elapsed, timebase);
    group.processCount++;
    group.cpu = addCpu(group.cpu, cpu);
    group.memory += memory;
    group.processes.push({ pid, name: process.name, cpu, memory });
  }
  const helpers: { process: ProcessSample; identity: Identity; owner: string }[] = [];
  const bundledAliases: { process: ProcessSample; identity: Identity & { bundle: string } }[] = [];
  const aliasBundles = new Map<string, string | null>();
  for (const process of current.processes.values()) {
    const identity = processIdentity(process, extensionOwner);
    if (identity?.bundle && !identity.id.startsWith("bundle:")) {
      const { bundle, id } = identity;
      const first = aliasBundles.get(id);
      aliasBundles.set(id, first === undefined || first === bundle ? bundle : null);
      bundledAliases.push({ process, identity: { ...identity, bundle } });
    } else if (identity) {
      add(process, identity);
    } else {
      const { name } = process;
      const standalone = { id: name.toLowerCase(), name, bundle: null };
      const suffix = ownerSuffix(name);
      if (suffix) {
        const owner = (alias(suffix)?.name ?? suffix).toLowerCase();
        helpers.push({ process, identity: standalone, owner });
      } else {
        add(process, standalone);
      }
    }
  }
  // Preserve a product's shared alias when it has one running bundle, never merge two bundles.
  for (const { process, identity } of bundledAliases) {
    const id = aliasBundles.get(identity.id) === null ? bundleId(identity.bundle) : identity.id;
    add(process, { ...identity, id });
  }
  if (helpers.length) {
    // Build the name index before adding inferred members: a helper must not become another
    // helper's evidence, and the process enumeration order must not choose its owner.
    const byName = new Map<string, AppGroup[]>();
    for (const group of entries.values()) {
      const name = group.name.toLowerCase();
      const groups = byName.get(name);
      if (groups) groups.push(group);
      else byName.set(name, [group]);
    }
    for (const { process, identity, owner } of helpers) {
      add(process, suffixGroup(process.path, byName.get(owner)) ?? identity);
    }
  }
  return rankGroups(entries.values(), sort);
}

function rankGroups(entries: Iterable<AppGroup>, sort: MachineSort) {
  function compare(
    a: Pick<MachineGroup, "cpu" | "memory">,
    b: Pick<MachineGroup, "cpu" | "memory">,
  ) {
    const cpuOrder = sort === "cpu" ? (b.cpu ?? -1) - (a.cpu ?? -1) : 0;
    return cpuOrder || b.memory - a.memory;
  }
  const ordered = [...entries].sort(
    (a, b) => compare(a, b) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  const groups = ordered.slice(0, 30);
  for (const group of groups)
    group.processes = group.processes.sort((a, b) => compare(a, b) || a.pid - b.pid).slice(0, 12);
  const rest = ordered.slice(30);
  if (!rest.length) return { groups, other: null };
  const other = { groupCount: rest.length, processCount: 0, cpu: null as number | null, memory: 0 };
  for (const group of rest) {
    other.processCount += group.processCount;
    other.cpu = addCpu(other.cpu, group.cpu);
    other.memory += group.memory;
  }
  return { groups, other };
}
