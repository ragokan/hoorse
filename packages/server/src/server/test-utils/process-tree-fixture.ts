import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, spyOn } from "bun:test";
import { waitFor as waitForAssertion } from "../../../../../test-utils/bun";
import { isProcessRunning as processRunning } from "../../../../../test-utils/process-liveness";
import { getErrorMessage } from "@hoorse/protocol/error-utils";

// Real process trees for the process-tree tests. Call `cleanUpProcessTrees` from `afterEach`.
//
// Nothing here may signal a process the test does not own:
// - `signalOwnedPid` and `withOwnedProcessKill` forward a signal only to a pid the fixture started
//   and refuse every other pid before the real `process.kill` runs.
// - Cleanup signals a descendant only while its identity (process birth) matches the one recorded
//   when it registered, so a pid that was killed, reaped and reused is left alone. The owner is
//   killed through its ChildProcess handle, which cannot reach a reused pid.

// Captured at import, before any test installs a spy, so liveness probes and forwarded signals
// reach the real function.
const realKill = process.kill.bind(process);

// One node of a process tree. Level 0 is the owner the test spawns; each level writes its pid to
// `level-<n>.pid` and starts the next level, until `depth`. Levels in `detachedLevels` start in
// their own session, which a process-group kill cannot reach.
const treeNodeSource = `
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const config = JSON.parse(process.env.TREE_FIXTURE);

function startChild() {
  const next = config.level + 1;
  if (config.neverStartLevel === next) return;
  const detached = config.detachedLevels.includes(next);
  const child = spawn(process.execPath, [__filename], {
    stdio: "ignore",
    detached,
    env: { ...process.env, TREE_FIXTURE: JSON.stringify({ ...config, level: next }) },
  });
  if (detached) child.unref();
}

if (config.ignoreSigterm) process.on("SIGTERM", () => {});
fs.writeFileSync(path.join(config.dir, "level-" + config.level + ".pid"), String(process.pid));
if (config.level < config.depth) startChild();
if (config.level === 0 && config.exitOwnerAfterSpawn) {
  process.exit(0);
}
setInterval(() => {}, 1000);
`;

export interface ProcessTreeOptions {
  /** Number of levels below the owner. */
  depth: number;
  detachedLevels: number[];
  /** Spawn the owner itself with `detached: true`, so it leads a process group. */
  detachedOwner?: boolean;
  ignoreSigterm: boolean;
  /** The owner exits on purpose; the fixture then neither owns its pid nor signals it. */
  exitOwnerAfterSpawn?: boolean;
  /** The node above this level does not start it, so the tree never becomes ready. */
  neverStartLevel?: number;
  readyTimeoutMs?: number;
}

export interface ProcessTreeFixture {
  owner: Bun.Subprocess;
  /** Pids by level, owner first. */
  pids: number[];
}

export class ProcessTreeStartError extends Error {
  constructor(
    /** Every pid the fixture had registered when startup failed; all were cleaned up. */
    readonly startedPids: number[],
    cause: unknown,
  ) {
    super(`process tree failed to start: ${getErrorMessage(cause)}`, { cause });
    this.name = "ProcessTreeStartError";
  }
}

export class ForeignProcessError extends Error {
  constructor(readonly pid: number) {
    super(`refused to signal pid ${pid}: the fixture did not start it`);
    this.name = "ForeignProcessError";
  }
}

export type ProcessSignal = string | number;

export interface ProcessOwnershipDeps {
  /** What identifies one incarnation of a pid (its birth); null when the process does not exist. */
  readIdentity(pid: number): Promise<string | null>;
  kill(pid: number, signal: ProcessSignal): void;
}

export interface OwnedHandle {
  pid?: number;
  kill(signal?: NodeJS.Signals): boolean;
}

export interface ProcessOwnership {
  /** Registers the handle before anything fallible runs. An owner that exits on purpose is skipped. */
  registerOwner(handle: OwnedHandle, options: { exitsOnPurpose: boolean }): void;
  /** Records the pid's identity once; a repeated registration changes nothing. */
  registerDescendant(pid: number): Promise<void>;
  isOwned(pid: number): boolean;
  registeredPids(): number[];
  /** Forwards to `kill` for an owned pid; throws for any other before `kill` runs. */
  signalOwned(pid: number, signal: ProcessSignal): void;
  /** Pids `signalOwned` refused since the last call. */
  takeRefusedPids(): number[];
  cleanUp(): Promise<void>;
}

export function createProcessOwnership(
  deps: ProcessOwnershipDeps = defaultOwnershipDeps,
): ProcessOwnership {
  const ownedPids = new Set<number>();
  const handles: OwnedHandle[] = [];
  const identities = new Map<number, string>();
  let refusedPids: number[] = [];

  return {
    registerOwner(handle, options) {
      if (options.exitsOnPurpose) return;
      handles.push(handle);
      if (typeof handle.pid === "number") ownedPids.add(handle.pid);
    },

    async registerDescendant(pid) {
      if (ownedPids.has(pid)) return;
      // Owned from now on, so a failed identity read still leaves the pid known to the guard.
      ownedPids.add(pid);
      const identity = await deps.readIdentity(pid);
      if (identity === null) {
        // Gone before it could be recorded: nothing to signal.
        ownedPids.delete(pid);
        return;
      }
      identities.set(pid, identity);
    },

    isOwned: (pid) => ownedPids.has(pid),

    registeredPids: () => [...ownedPids],

    signalOwned(pid, signal) {
      if (!ownedPids.has(pid)) {
        refusedPids.push(pid);
        throw new ForeignProcessError(pid);
      }
      deps.kill(pid, signal);
    },

    takeRefusedPids() {
      const taken = refusedPids;
      refusedPids = [];
      return taken;
    },

    async cleanUp() {
      const results = await Promise.allSettled(
        [...identities].map(async ([pid, identity]) => {
          // A different identity, or none, means the pid is not the process we registered.
          if ((await deps.readIdentity(pid)) !== identity) return;
          try {
            deps.kill(pid, "SIGKILL");
          } catch {
            // Ignore cleanup races.
          }
        }),
      );
      for (const handle of handles) handle.kill("SIGKILL");
      ownedPids.clear();
      identities.clear();
      handles.length = 0;
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
    },
  };
}

// The process's start time. `lstart` has whole-second precision.
export async function readProcessIdentity(pid: number): Promise<string | null> {
  const child = Bun.spawn(["ps", "-o", "lstart=", "-p", String(pid)], {
    env: { ...process.env, LC_ALL: "C" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  // `ps -p` exits 1 when the pid does not exist.
  if (exitCode === 1) return null;
  if (exitCode !== 0) throw new Error(`ps failed (${exitCode}): ${stderr}`);
  return stdout.trim() || null;
}

const defaultOwnershipDeps: ProcessOwnershipDeps = {
  readIdentity: readProcessIdentity,
  kill: (pid, signal) => {
    realKill(pid, signal);
  },
};

const ownership = createProcessOwnership();
let tempDirs: string[] = [];

export function isProcessRunning(pid: number): boolean {
  return processRunning(pid, (id, signal) => realKill(id, signal));
}

const waitFor = (check: () => Promise<boolean> | boolean, timeout: number, message: string) =>
  waitForAssertion(
    async () => {
      if (!(await check())) throw new Error(message);
    },
    { timeout, interval: 50 },
  );

async function readPidFileNumber(filePath: string): Promise<number | null> {
  try {
    const raw = (await Bun.file(filePath).text()).trim();
    const pid = Number.parseInt(raw, 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export async function startProcessTree(options: ProcessTreeOptions): Promise<ProcessTreeFixture> {
  const dir = await mkdtemp(join(tmpdir(), "hoorse-server-tree-kill-"));
  tempDirs.push(dir);
  try {
    return await spawnProcessTree(options, dir);
  } catch (error) {
    const startedPids = ownership.registeredPids();
    await cleanUpProcessTrees();
    throw new ProcessTreeStartError(startedPids, error);
  }
}

async function spawnProcessTree(
  options: ProcessTreeOptions,
  dir: string,
): Promise<ProcessTreeFixture> {
  const scriptPath = join(dir, "tree-node.cjs");
  await Bun.write(scriptPath, treeNodeSource);

  const owner = Bun.spawn([process.execPath, scriptPath], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    detached: options.detachedOwner ?? false,
    env: {
      ...process.env,
      TREE_FIXTURE: JSON.stringify({
        dir,
        level: 0,
        depth: options.depth,
        detachedLevels: options.detachedLevels,
        ignoreSigterm: options.ignoreSigterm,
        exitOwnerAfterSpawn: options.exitOwnerAfterSpawn ?? false,
        neverStartLevel: options.neverStartLevel ?? null,
      }),
    },
  });
  ownership.registerOwner(
    {
      pid: owner.pid,
      kill: (signal) => {
        owner.kill(signal);
        return true;
      },
    },
    { exitsOnPurpose: options.exitOwnerAfterSpawn ?? false },
  );
  expect(owner.pid).toBeTypeOf("number");

  const pids: number[] = [];
  await waitFor(
    async () => {
      pids.length = 0;
      for (let level = 0; level <= options.depth; level += 1) {
        const pid = await readPidFileNumber(join(dir, `level-${level}.pid`));
        if (pid === null) return false;
        pids.push(pid);
        // Level 0 is the owner, registered above. Each deeper level is registered the moment its
        // pid file appears, so a startup that stalls partway still cleans up what began.
        if (level > 0) await ownership.registerDescendant(pid);
      }
      return true;
    },
    options.readyTimeoutMs ?? 5000,
    "tree did not start every level in time",
  );
  // An exiting owner is gone by now or about to be; the others must be running.
  const mustRun = options.exitOwnerAfterSpawn ? pids.slice(1) : pids;
  expect(mustRun.map(isProcessRunning)).toEqual(mustRun.map(() => true));
  return { owner, pids };
}

/** A `signalPid` for `killProcessTree` that refuses every pid the fixture did not start. */
export function signalOwnedPid(pid: number, signal: ProcessSignal): void {
  ownership.signalOwned(pid, signal);
}

/**
 * Runs `run` with `process.kill` forwarding only to pids the fixture started. A pid it did not
 * start is refused before the real `process.kill` runs; the call then fails, and so does the test
 * once `run` settles, even if production code swallowed the error.
 */
export async function withOwnedProcessKill<T>(run: () => Promise<T>): Promise<T> {
  ownership.takeRefusedPids();
  const guard = spyOn(process, "kill").mockImplementation((pid, signal) => {
    ownership.signalOwned(pid, signal ?? "SIGTERM");
    return true;
  });
  try {
    expect(process.kill).toBe(guard);
    const result = await run();
    expect(ownership.takeRefusedPids()).toEqual([]);
    return result;
  } finally {
    guard.mockRestore();
  }
}

export async function expectAllStopped(pids: number[], message: string): Promise<void> {
  await waitFor(() => pids.every((pid) => !isProcessRunning(pid)), 5000, message);
}

export async function cleanUpProcessTrees(): Promise<void> {
  try {
    await ownership.cleanUp();
  } finally {
    for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
    tempDirs = [];
  }
}
