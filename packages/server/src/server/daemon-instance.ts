import { mkdir, open } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  getPidLockInfo,
  isPidLockOwnerRunning,
  isSamePidLock,
  releasePidLock,
  type PidLockInfo,
} from "./pid-lock.js";
import { daemonLaunchEnvironment } from "./config-environment.js";
import { readLogFileSettings } from "./log-file-settings.js";

import { getErrorMessage } from "@hoorse/protocol/error-utils";
import { errorCode } from "../utils/errno.js";
import { killProcessTree } from "../utils/process-tree.js";
import { DETACHED_DAEMON_FLAG } from "./runtime.js";

// Process ownership shared by CLI commands.
// Keep daemon bootstrap and WebSocket schemas out of its dependency tree.
export { resolveHoorseHome } from "./hoorse-home.js";
export { ensurePrivateDirectory } from "./private-files.js";
export { cliIdentity, type CliIdentity } from "./cli-identity.js";
export { readLocalCredentialForTarget } from "./local-credential.js";
export { readStartFailure } from "./start-failure.js";

export {
  isSamePidLock as isSameDaemonInstance,
  type PidLockInfo as DaemonInstance,
} from "./pid-lock.js";

export class DaemonInstanceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function readDaemonInstance(home: string): Promise<PidLockInfo | null> {
  const lock = await getPidLockInfo(home);
  return lock && isPidLockOwnerRunning(lock) ? lock : null;
}

export function daemonLogPath(home: string): string {
  try {
    return path.resolve(home, readLogFileSettings(home).log?.file?.path ?? "daemon.log");
  } catch {
    return path.join(home, "daemon.log");
  }
}

export async function waitForDaemonReady(
  home: string,
  options: {
    timeoutMs?: number;
    instance?: PidLockInfo;
    signal?: AbortSignal;
  } = {},
): Promise<PidLockInfo & { listen: string }> {
  const deadline = Date.now() + (options.timeoutMs ?? 600_000);
  while (true) {
    options.signal?.throwIfAborted();
    const instance = await readDaemonInstance(home);
    if (!instance)
      throw new DaemonInstanceError(
        "DAEMON_NOT_RUNNING",
        `Daemon is not running for ${home}. Start with: hoorse daemon start --home ${JSON.stringify(home)}`,
      );
    if (options.instance && !isSamePidLock(instance, options.instance)) {
      throw new DaemonInstanceError(
        "DAEMON_REPLACED",
        `Daemon changed for ${home}; refusing to follow PID ${instance.pid}.`,
      );
    }
    if (instance.listen) return { ...instance, listen: instance.listen };
    if (Date.now() >= deadline) throw notReady(home, instance);
    await delay(100, undefined, { signal: options.signal });
  }
}

/**
 * Starts a daemon that nothing waits on. Its stderr is the daemon log, so Bun's own crash report,
 * which no JavaScript handler sees, still lands there.
 */
export async function spawnDetachedDaemon(input: {
  home: string;
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}): Promise<Bun.Subprocess> {
  const logPath = daemonLogPath(input.home);
  const log = await mkdir(path.dirname(logPath), { recursive: true, mode: 0o700 })
    .then(() => open(logPath, "a", 0o600))
    .catch(() => null);
  try {
    return Bun.spawn([input.command, ...input.args], {
      env: input.env,
      detached: true,
      stdio: ["ignore", "ignore", log?.fd ?? "ignore"],
    });
  } finally {
    await log?.close();
  }
}

/** A failed start, with the end of the daemon log it wrote. */
async function startFailed(home: string, reason: string): Promise<DaemonInstanceError> {
  const logPath = daemonLogPath(home);
  const log = await Bun.file(logPath)
    .text()
    .catch(() => "");
  return new DaemonInstanceError(
    "DAEMON_START_FAILED",
    `Daemon failed to start (${reason}). Logs: ${logPath}\n${log.split("\n").slice(-30).join("\n")}`,
  );
}

function notReady(home: string, instance: PidLockInfo): DaemonInstanceError {
  return new DaemonInstanceError(
    "DAEMON_NOT_READY",
    `Daemon PID ${instance.pid} remains running but is not ready for ${home}.\nLogs: ${daemonLogPath(home)}\nStatus: hoorse daemon status --home ${JSON.stringify(home)}\nStop: hoorse daemon stop --home ${JSON.stringify(home)}`,
  );
}

function requestInstanceStop(instance: PidLockInfo): void {
  try {
    process.kill(instance.pid, "SIGTERM");
  } catch (error) {
    if (errorCode(error) !== "ESRCH") throw error;
  }
}

export async function stopDaemonInstance(
  home: string,
  options: {
    instance?: Pick<PidLockInfo, "pid" | "startedAt">;
    force?: boolean;
    timeoutMs?: number;
    killTimeoutMs?: number;
  } = {},
): Promise<{
  action: "stopped" | "not_running";
  pid: number | null;
  forced: boolean;
}> {
  const { timeoutMs = 15_000, killTimeoutMs = 3_000 } = options;
  const deadline = Date.now() + timeoutMs;
  const instance = await getPidLockInfo(home);
  if (options.instance && instance && !isSamePidLock(instance, options.instance)) {
    throw new DaemonInstanceError(
      "DAEMON_REPLACED",
      `Daemon changed for ${home}; refusing to stop PID ${instance.pid}.`,
    );
  }
  if (!instance || !isPidLockOwnerRunning(instance)) {
    if (instance)
      await releasePidLock(home, { ownerPid: instance.pid, startedAt: instance.startedAt });
    return {
      action: "not_running",
      pid: instance?.pid ?? null,
      forced: false,
    };
  }
  if (instance.pid <= 1 || instance.pid === process.pid)
    throw new Error("Refusing to stop invalid daemon PID");
  let forced = false;
  requestInstanceStop(instance);
  const waitForExit = async (waitMs: number) => {
    const exitDeadline = Date.now() + waitMs;
    while (isPidLockOwnerRunning(instance)) {
      const current = await getPidLockInfo(home);
      if (current && !isSamePidLock(instance, current))
        throw new DaemonInstanceError(
          "DAEMON_REPLACED",
          `Daemon changed for ${home}; stop of PID ${instance.pid} was not confirmed.`,
        );
      if (Date.now() >= exitDeadline) return false;
      await delay(100);
    }
    return true;
  };
  let stopped = await waitForExit(forced ? killTimeoutMs : Math.max(0, deadline - Date.now()));
  if (!stopped && options.force && !forced) {
    await killProcessTree(instance.pid, "SIGKILL");
    forced = true;
    stopped = await waitForExit(killTimeoutMs);
  }
  if (!stopped)
    throw new DaemonInstanceError(
      "STOP_NOT_CONFIRMED",
      `Timed out waiting for daemon PID ${instance.pid} in ${home} to exit${options.force ? "" : "; use --force to permit forced cleanup"}.`,
    );
  await releasePidLock(home, { ownerPid: instance.pid, startedAt: instance.startedAt });
  return {
    action: "stopped",
    pid: instance.pid,
    forced,
  };
}

export async function startDaemonInstance(input: {
  home: string;
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  mode: "managed" | "deployment";
  foreground?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  onAcquired?: (instance: PidLockInfo) => void;
  onReady?: (instance: PidLockInfo & { listen: string }) => void;
}): Promise<{ instance: PidLockInfo; spawned: boolean }> {
  input.signal?.throwIfAborted();
  const existing = await readDaemonInstance(input.home);
  input.signal?.throwIfAborted();
  if (existing) return { instance: existing, spawned: false };
  if (input.foreground) {
    const env = daemonLaunchEnvironment(input);
    const executable = Bun.which(input.command, { PATH: env.PATH });
    if (!executable) throw new Error(`Unable to resolve daemon command: ${input.command}`);
    // Bun supports execve; the package's Node 20 process types predate it.
    const execve: unknown = Reflect.get(process, "execve");
    if (typeof execve !== "function")
      throw new Error("This runtime cannot replace the daemon process");
    Reflect.apply(execve, process, [executable, [executable, ...input.args], env]);
  }
  const { timeoutMs = 600_000, signal, onAcquired = () => {}, onReady = () => {} } = input;
  // Nothing relaunches a daemon started here, so it relaunches itself when it restarts.
  let child: Bun.Subprocess;
  try {
    child = await spawnDetachedDaemon({
      home: input.home,
      command: input.command,
      args: [...input.args, DETACHED_DAEMON_FLAG],
      env: daemonLaunchEnvironment(input),
    });
  } catch (error) {
    throw await startFailed(input.home, getErrorMessage(error));
  }
  // A daemon that dies of a signal exits with 128 plus the signal number.
  let exitCode: number | undefined;
  const exited = child.exited.then((code) => (exitCode = code));
  const cancel = () => {
    if (exitCode === undefined) {
      child.ref();
      child.kill("SIGTERM");
    }
  };
  signal?.addEventListener("abort", cancel, { once: true });
  child.unref();
  const deadline = Date.now() + timeoutMs;
  let acquired: PidLockInfo | undefined;
  async function waitUntilReady() {
    while (true) {
      signal?.throwIfAborted();
      const instance = await readDaemonInstance(input.home);
      if (instance && instance.pid !== child.pid) return { instance, spawned: false };
      if (instance && !acquired) {
        acquired = instance;
        onAcquired(instance);
      }
      if (exitCode !== undefined) throw await startFailed(input.home, `exit ${exitCode}`);
      if (instance?.listen) {
        const ready = { ...instance, listen: instance.listen };
        onReady(ready);
        return {
          instance: ready,
          spawned: true,
        };
      }
      if (Date.now() >= deadline) {
        if (acquired) throw notReady(input.home, acquired);
        throw new DaemonInstanceError(
          "DAEMON_NOT_READY",
          `Daemon PID ${child.pid} remains running but has not published its lock for ${input.home}. Logs: ${daemonLogPath(input.home)}. Check hoorse daemon status --home ${JSON.stringify(input.home)}. Stop with hoorse daemon stop --home ${JSON.stringify(input.home)} once its lock is published, or signal this PID.`,
        );
      }
      await delay(100, undefined, { signal });
    }
  }
  try {
    return await waitUntilReady();
  } catch (error) {
    if (!(error instanceof DaemonInstanceError && error.code === "DAEMON_NOT_READY")) {
      cancel();
      const stopped = await Promise.race([
        exited.then(() => true),
        delay(15_000, false, { ref: false }),
      ]);
      if (!stopped) {
        await killProcessTree(child.pid, "SIGKILL");
        await exited;
      }
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
