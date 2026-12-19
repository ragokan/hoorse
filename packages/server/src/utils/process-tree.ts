// Finds the descendants of a pid by parent links and signals them. No dependencies on the rest of
// the server: the CLI's daemon stop loads this file.
//
// A process-group kill is not enough. A child that is not a group leader answers ESRCH to
// kill(-pid), and a descendant that called setsid is out of the group.

import { errorCode } from "./errno.js";

const PS_TIMEOUT_MS = 15_000;

export interface ProcessLink {
  pid: number;
  ppid: number;
}

/** Every process in the tree mapped to its direct children, ascending. The root is always a key. */
export type ProcessTree = Map<number, number[]>;

export interface KillProcessTreeOptions {
  signalPid?: (pid: number, signal: NodeJS.Signals | number) => void;
}

export function groupChildrenByParent<T extends ProcessLink>(
  entries: Iterable<T>,
): Map<number, T[]> {
  const childrenByParent = new Map<number, T[]>();
  for (const entry of entries) {
    const siblings = childrenByParent.get(entry.ppid) ?? [];
    siblings.push(entry);
    childrenByParent.set(entry.ppid, siblings);
  }
  return childrenByParent;
}

/** Reads one `ps` process table and walks it from the root. */
export async function collectProcessTree(rootPid: number): Promise<ProcessTree> {
  assertPid(rootPid);
  return walkTree(rootPid, groupChildrenByParent(await listProcessLinks()));
}

/**
 * Signals `pid` and every descendant, each process before its own descendants (see
 * `orderForSignalling`). Every captured process is attempted, even after one refuses its signal:
 * a cleanup that stopped at a refusal (EPERM) would spare the processes after it, and a descendant
 * that left the process group is reachable only here. Resolves once all were signalled; rejects
 * with the first error that is not ESRCH, after the last attempt. A listing that cannot be read
 * leaves only `pid`, so the root is still signalled.
 */
export async function killProcessTree(
  pid: number,
  signal: NodeJS.Signals | number,
  options: KillProcessTreeOptions = {},
): Promise<void> {
  assertPid(pid);
  let tree: ProcessTree;
  try {
    tree = await collectProcessTree(pid);
  } catch {
    tree = new Map([[pid, []]]);
  }
  const signalPid = options.signalPid ?? ((target, value) => process.kill(target, value));
  const refusals: unknown[] = [];
  for (const target of orderForSignalling(tree, pid)) {
    try {
      signalPid(target, signal);
    } catch (error) {
      if (errorCode(error) !== "ESRCH") {
        refusals.push(error);
      }
    }
  }
  if (refusals.length > 0) {
    throw refusals[0];
  }
}

/**
 * The root, then each level below it, siblings in ascending pid. A process sees only its own
 * children die, so signalling every process before its descendants means none can wake on a
 * child's death and run its next command before its own signal arrives: a shell waiting on a
 * command is killed first and never runs what follows. The tree is read before the first signal,
 * so a parent that dies first does not hide its children; they are signalled by pid.
 */
export function orderForSignalling(tree: ProcessTree, rootPid: number): number[] {
  const ordered = [rootPid];
  const seen = new Set(ordered);
  for (const pid of ordered) {
    for (const child of tree.get(pid) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      ordered.push(child);
    }
  }
  return ordered;
}

class InvalidProcessIdError extends Error {
  constructor(readonly pid: number) {
    super(`pid must be a positive integer other than 1, got ${pid}`);
    this.name = "InvalidProcessIdError";
  }
}

function assertPid(pid: number): void {
  // kill(0) and kill(-1) signal the caller's group and every process the caller may signal. Pid 1
  // is init: every orphan is reparented to it, so its tree is every process on the machine.
  if (!Number.isSafeInteger(pid) || pid <= 1) {
    throw new InvalidProcessIdError(pid);
  }
}

function walkTree(rootPid: number, childrenByParent: Map<number, ProcessLink[]>): ProcessTree {
  const tree: ProcessTree = new Map();
  const pending = [rootPid];
  while (pending.length > 0) {
    const pid = pending.shift()!;
    if (tree.has(pid)) continue;
    const children = (childrenByParent.get(pid) ?? []).map((entry) => entry.pid);
    children.sort((a, b) => a - b);
    tree.set(pid, children);
    pending.push(...children);
  }
  return tree;
}

async function listProcessLinks(): Promise<ProcessLink[]> {
  const ps = Bun.spawn(["ps", "-A", "-o", "pid=", "-o", "ppid="], {
    // Bun finds `ps` on the PATH it started with unless it is given the live environment.
    env: process.env,
    stdout: "pipe",
    stderr: "ignore",
    timeout: PS_TIMEOUT_MS,
  });
  const stdout = await new Response(ps.stdout).text();
  // A ps the timeout killed, or one that failed, may have printed part of the table.
  if ((await ps.exited) !== 0) throw new Error(`ps failed (${ps.signalCode ?? ps.exitCode})`);
  const links: ProcessLink[] = [];
  for (const line of stdout.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s*$/);
    if (match) links.push({ pid: Number(match[1]), ppid: Number(match[2]) });
  }
  if (links.length === 0) {
    throw new Error("ps returned no processes");
  }
  return links;
}
