// Heavy-command admission (docs/caching.md#heavy-commands): a machine-wide budget of slots that CI
// runs, `bun run t`, build:shared and build:web share with commands run under `lockf` on a slot's
// file. A slot is a flock(2) lock, which the kernel drops when its holder dies, so none goes stale.

import { dlopen, FFIType } from "bun:ffi";
import * as fs from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { cacheRoot } from "./cache-root";

export const readText = (path: string) => {
  try {
    return fs.readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

/** A command's output, or undefined when it failed or could not start (no such executable). */
export const output = (argv: string[]) => {
  try {
    const result = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" });
    return result.exitCode === 0 ? result.stdout.toString().trim() : undefined;
  } catch {
    return undefined;
  }
};

// ---------------------------------------------------------------------------------------------
// Locks.

const LOCK_EX = 2;
const LOCK_NB = 4;
let flockCall: ((fd: number, operation: number) => number) | undefined;
function flock(fd: number, operation: number) {
  const libc = process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6";
  flockCall ??= dlopen(libc, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } })
    .symbols.flock;
  return flockCall(fd, operation) === 0;
}

function sameFile(fd: number, path: string) {
  try {
    const [held, named] = [fs.fstatSync(fd), fs.statSync(path)];
    return held.ino === named.ino && held.dev === named.dev;
  } catch {
    return false;
  }
}

export interface Held {
  release(): void;
}

/** The lock at path, or undefined while another process holds it. */
export function tryLock(path: string): Held | undefined {
  fs.mkdirSync(dirname(path), { recursive: true });
  for (;;) {
    const fd = fs.openSync(path, fs.constants.O_RDWR | fs.constants.O_CREAT, 0o644);
    if (!flock(fd, LOCK_EX | LOCK_NB)) {
      fs.closeSync(fd);
      return undefined;
    }
    // Lock the file at path, not one removed while this waited.
    if (sameFile(fd, path)) {
      fs.ftruncateSync(fd);
      const where = process.cwd().replace(homedir(), "~");
      fs.writeSync(fd, `pid ${process.pid} in ${where} since ${new Date().toISOString()}`);
      let held = true;
      const release = () => {
        if (!held) return;
        held = false;
        // A released lock names no holder: the next one, or a lockf, which writes nothing.
        try {
          fs.ftruncateSync(fd);
        } catch {
          // Best effort.
        }
        fs.closeSync(fd);
      };
      return { release };
    }
    fs.closeSync(fd);
  }
}

// ---------------------------------------------------------------------------------------------
// Admission.

/** The memory CI's steps and heavy commands wait for (docs/testing.md#parallelism-and-caches). */
export const MEMORY_FLOOR_GB = 3;
const DEFAULT_HEAVY_SLOTS = 3;
/**
 * Workers serialize heavy commands with `lockf -k` on this file. It is the default cache's first
 * slot, so a command under that lockf counts against the same budget.
 */
const HEAVY_ALIAS = join(homedir(), ".cache/hoorse-heavy.lock");
const ADMITTED = "HOORSE_HEAVY_ADMITTED";

/**
 * Free, inactive and speculative memory, which macOS hands out without swapping. Infinity where
 * vm_stat cannot be read: admission is advisory.
 */
export function availableGB() {
  const text = output(["vm_stat"]);
  if (!text) return Infinity;
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? 16384);
  const pages = (name: string) => Number(new RegExp(`${name}:\\s+(\\d+)`).exec(text)?.[1] ?? 0);
  return ((pages("free") + pages("inactive") + pages("speculative")) * page) / 2 ** 30;
}

/** The slot lock files: HOORSE_HEAVY_SLOTS of them (3 by default); 0 turns admission off. */
export function heavySlots(root = cacheRoot(), env: NodeJS.ProcessEnv = process.env) {
  const count =
    env.HOORSE_HEAVY_SLOTS === undefined ? DEFAULT_HEAVY_SLOTS : Number(env.HOORSE_HEAVY_SLOTS);
  const slot = (n: number) => join(root, "locks/heavy", `${n}.lock`);
  const first = root === join(homedir(), ".cache/hoorse") ? HEAVY_ALIAS : slot(0);
  return Array.from({ length: Math.max(0, Math.floor(count) || 0) }, (_, n) =>
    n ? slot(n) : first,
  );
}

let ancestors: { pid: number; command: string }[] | undefined;
/** The processes above this one, read once. */
function ancestorProcesses() {
  if (ancestors) return ancestors;
  const table = output(["ps", "-A", "-ww", "-o", "pid=,ppid=,command="]) ?? "";
  const rows = new Map<number, { parent: number; command: string }>();
  for (const [, pid, parent, command] of table.matchAll(/^\s*(\d+)\s+(\d+)\s+(.*)$/gm))
    rows.set(Number(pid), { parent: Number(parent), command: command });
  ancestors = [];
  for (let pid = process.ppid, depth = 0; pid > 1 && depth < 64; depth++) {
    const row = rows.get(pid);
    if (!row) break;
    ancestors.push({ pid, command: row.command });
    pid = row.parent;
  }
  return ancestors;
}

/** Whether a process above this one runs under `lockf` on path: then it holds that slot for us. */
const ancestorLocks = (path: string) =>
  ancestorProcesses().some(
    ({ command }) => /(^|\/)lockf\s/.test(command) && command.includes(path),
  );

/**
 * Whether a process above this one holds the lock at path: a `lockf` on it, or a tryLock() whose line
 * names an ancestor while the lock is still taken (a CI run took it as its heavy slot).
 */
export function holdsLock(path: string) {
  if (ancestorLocks(path)) return true;
  const pid = Number(/^pid (\d+)/.exec(readText(path)?.trim() ?? "")?.[1]);
  if (!pid || !ancestorProcesses().some((process) => process.pid === pid)) return false;
  const probe = tryLock(path);
  probe?.release();
  return !probe;
}

/** Whether this process holds a heavy slot: through admit(), its parent's, or a `lockf` above it. */
export function holdsSlot(root = cacheRoot()) {
  return process.env[ADMITTED] === "1" || heavySlots(root).some(ancestorLocks);
}

/** The longest a command waits for a heavy slot before it runs without one. */
const HEAVY_MAX_WAIT_MS = 10 * 60 * 1000;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};
/** Who holds a slot: tryLock()'s line while its process lives, else a `lockf`, which writes none. */
function holderOf(slot: string) {
  const line = readText(slot)?.trim();
  const pid = Number(/^pid (\d+)/.exec(line ?? "")?.[1]);
  return line && pid && alive(pid) ? line : "a lockf";
}
const duration = (ms: number) =>
  ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`;

/** Marks this process and its children as admitted until release(). */
function admitted(slot?: Held): Held {
  process.env[ADMITTED] = "1";
  return {
    release() {
      delete process.env[ADMITTED];
      slot?.release();
    },
  };
}

/**
 * A heavy slot (an export, a build, a browser or e2e test run, a CI run), once one is free and,
 * with `memory`, once 3 GB are free. Advisory: none off macOS, and after `maxWaitMs` the command
 * runs without one, its children counted with it. A process that holds one (holdsSlot()) is not
 * admitted twice. `cancelled` stops the wait with an error.
 */
export async function admit(
  label: string,
  o: {
    root?: string;
    memory?: boolean;
    log?: (line: string) => void;
    pollMs?: number;
    maxWaitMs?: number;
    cancelled?: () => boolean;
  } = {},
): Promise<Held> {
  const none = { release() {} };
  const slots = heavySlots(o.root);
  if (process.platform !== "darwin" || !slots.length || holdsSlot(o.root)) return none;
  const log = o.log ?? ((line: string) => console.error(line));
  const said = new Set<string>();
  const once = (kind: string, line: string) => void (said.has(kind) || (said.add(kind), log(line)));
  const most = o.maxWaitMs ?? HEAVY_MAX_WAIT_MS;
  const skip = `HOORSE_HEAVY_SLOTS=0 skips the wait; it runs anyway after ${duration(most)}`;
  for (const start = Date.now(); ;) {
    if (o.cancelled?.()) throw new Error(`${label}: cancelled while waiting for a heavy slot`);
    const free = o.memory === false ? Infinity : availableGB();
    if (free >= MEMORY_FLOOR_GB) {
      for (const slot of slots) {
        const held = tryLock(slot);
        if (held) return admitted(held);
      }
      const holders = slots.map(holderOf).join("; ");
      once(
        "slot",
        `heavy: ${label} waits for one of ${slots.length} heavy slots (${holders}); ${skip}`,
      );
    } else {
      const short = `${free.toFixed(1)} GB free`;
      once(
        "memory",
        `heavy: ${label} waits for ${MEMORY_FLOOR_GB} GB of free memory (${short}); ${skip}`,
      );
    }
    if (Date.now() - start >= most) {
      log(`heavy: ${label} runs without a heavy slot after waiting ${duration(most)}`);
      return admitted();
    }
    await Bun.sleep(o.pollMs ?? 1000);
  }
}

/** admit() for a command that runs either way: when admission itself fails, one line and no slot. */
export async function admitAdvisory(label: string, o: Parameters<typeof admit>[1] = {}) {
  try {
    return await admit(label, o);
  } catch (error) {
    const log = o.log ?? ((line: string) => console.error(line));
    log(
      `heavy: ${label} runs without a heavy slot: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { release() {} };
  }
}
