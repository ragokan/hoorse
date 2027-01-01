import type { OwnerRecord, OwnerStore } from "./owner-store";
export type { OwnerRecord } from "./owner-store";
import { localDaemonStartArgs, localDaemonStopArgs } from "@hoorse/protocol/local-daemon";
import { isRecord } from "@hoorse/protocol/guards";
import { isSameDaemon, type DaemonLock } from "./daemon-lock";
import { APP_NAME } from "../../../core/native/app-channel";

/**
 * `service` is the launchd agent the user installed: another launcher's daemon that Hoorse still
 * never stops, but one the user set up on purpose.
 */
type LocalDaemonStartedBy = "app" | "service" | "other";

/** How to stop a daemon another launcher started, when it isn't production's launchd agent. */
interface StrayStop {
  stopCommands?: readonly string[];
}

export type LocalDaemonStatus =
  | { state: "stopped" }
  | ({ state: "starting"; startedBy: LocalDaemonStartedBy } & StrayStop)
  | ({
      state: "running";
      startedBy: LocalDaemonStartedBy;
      pid: number;
      listen: string;
      serverId: string | null;
    } & StrayStop)
  | { state: "failed"; message: string };

export interface LocalDaemonDeps {
  home: string;
  /** The CLI's name, for messages: `hoorse`, or `hoorse-beta` for the beta. */
  binaryName?: string;
  readLock(home: string): Promise<DaemonLock | null>;
  /** The lock file even when its daemon has exited, which a crash leaves behind. */
  readLockFile(home: string): Promise<(DaemonLock & { alive: boolean }) | null>;
  resolveBinary(): Promise<string | null>;
  /** Runs `hoorse <args>` and returns its parsed `--json` output; rejects on a failed exit. */
  runCli(input: { binary: string; args: string[]; timeoutMs: number }): Promise<unknown>;
  /** Why the daemon in `home` must not start, or null. */
  checkStartable(home: string): Promise<string | null>;
  /** The main PID the OS service manager runs for the installed Hoorse service, or null. */
  readServicePid(): Promise<number | null>;
  /**
   * What Settings tells the user to run for a daemon another launcher started. Unset, it names
   * production's launchd agent; the beta has none and names its own CLI and home instead.
   */
  strayStopCommands?: readonly string[];
  owners: OwnerStore;
  now(): number;
  /** Runs `run` every `ms` until the returned function is called: the crash check's timer. */
  every(ms: number, run: () => Promise<void>): () => void;
  onStatus(status: LocalDaemonStatus): void;
  warn?(message: string, details: Record<string, unknown>): void;
}

export interface LocalDaemon {
  /** The daemon home this app manages. */
  readonly home: string;
  status(): Promise<LocalDaemonStatus>;
  /** Adopts a daemon this app started earlier, leaves anyone else's alone, else starts one. */
  ensureRunning(): Promise<LocalDaemonStatus>;
  /** Stops managing: forgets ownership and leaves the daemon running. */
  release(): Promise<void>;
  /** Whether quitting may have a daemon to stop. Synchronous for `before-quit`. */
  mayOwnDaemon(): boolean;
  /** Stops the daemon this app started, if that same process still runs. */
  stopOwned(): Promise<"stopped" | "not_owned">;
}

// How often the app looks for a crash of the daemon it started.
const OWNED_CHECK_INTERVAL_MS = 5_000;
const START_TIMEOUT_S = 60;
const STOP_TIMEOUT_S = 15;
const CLI_GRACE_MS = 5_000;
// Clock slack around the start window when matching a lock to an unfinished start.
const START_WINDOW_SLACK_MS = 2_000;
// A restarting daemon leaves its lock without an endpoint until its successor takes it over, which
// the successor does within 15 s. A daemon relaunching itself after a crash does the same.
const RESTART_GRACE_MS = 15_000;
// A daemon that crashes again soon after a relaunch waits longer each time, until one runs this long.
const RELAUNCH_DELAYS_MS = [0, 10_000, 60_000, 300_000];
const RELAUNCH_STABLE_MS = 10 * 60_000;

function ownsLock(record: OwnerRecord, lock: DaemonLock): boolean {
  // A restart replaces the daemon process, and the successor keeps the lock's startedAt, which
  // names the launch. A daemon launched later, or one reusing the PID, has another startedAt.
  if (record.daemon) return record.daemon.startedAt === lock.startedAt;
  const spawnedAt = Date.parse(record.spawnedAt);
  const startedAt = Date.parse(lock.startedAt);
  if (Number.isNaN(spawnedAt) || Number.isNaN(startedAt)) return false;
  return (
    startedAt >= spawnedAt - START_WINDOW_SLACK_MS &&
    startedAt <= spawnedAt + (START_TIMEOUT_S + CLI_GRACE_MS / 1000) * 1000 + START_WINDOW_SLACK_MS
  );
}

function statusFromLock(
  lock: DaemonLock,
  startedBy: LocalDaemonStartedBy,
  strayStopCommands?: readonly string[],
): LocalDaemonStatus {
  const stray =
    startedBy === "other" && strayStopCommands ? { stopCommands: strayStopCommands } : {};
  if (!lock.listen) return { state: "starting", startedBy, ...stray };
  return {
    state: "running",
    startedBy,
    pid: lock.pid,
    listen: lock.listen,
    serverId: lock.serverId,
    ...stray,
  };
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0]?.trim() || "The daemon didn't start.";
}

export function createLocalDaemon(deps: LocalDaemonDeps): LocalDaemon {
  const { home } = deps;
  const lockStatus = (lock: DaemonLock, startedBy: LocalDaemonStartedBy) =>
    statusFromLock(lock, startedBy, deps.strayStopCommands);
  let owner: OwnerRecord | null = null;
  let binary: string | null = null;
  let lastFailure: string | null = null;
  let start: Promise<LocalDaemonStatus> | null = null;
  // The daemon the service manager last confirmed as the installed service. Only a match is kept:
  // a stray daemon is asked about again, since the service may start in its place.
  let confirmedService: { pid: number; startedAt: string } | null = null;
  let deadSince: number | null = null;
  let relaunches = 0;
  let lastRelaunchAt = Number.NEGATIVE_INFINITY;
  let stopChecking: (() => void) | null = null;

  /** Who runs a daemon this app didn't start: the user's installed OS service, or someone else. */
  async function unownedStartedBy(lock: DaemonLock): Promise<"service" | "other"> {
    if (confirmedService && isSameDaemon(confirmedService, lock)) return "service";
    const servicePid = await deps.readServicePid().catch(() => null);
    if (servicePid !== lock.pid) return "other";
    confirmedService = { pid: lock.pid, startedAt: lock.startedAt };
    return "service";
  }

  async function setOwner(record: OwnerRecord | null): Promise<void> {
    owner = record;
    // Only a daemon this app owns is checked, so an app that owns none wakes for nothing.
    if (record?.daemon) stopChecking ??= deps.every(OWNED_CHECK_INTERVAL_MS, checkOwned);
    else {
      stopChecking?.();
      stopChecking = null;
    }
    await deps.owners.write(record);
  }

  async function currentStatus(): Promise<LocalDaemonStatus> {
    if (start) return { state: "starting", startedBy: "app" };
    const lock = await deps.readLock(home);
    if (lock) {
      if (owner && ownsLock(owner, lock)) {
        if (owner.daemon && !isSameDaemon(owner.daemon, lock))
          await setOwner({ ...owner, daemon: { pid: lock.pid, startedAt: lock.startedAt } });
        return lockStatus(lock, "app");
      }
      return lockStatus(lock, await unownedStartedBy(lock));
    }
    if (lastFailure) return { state: "failed", message: lastFailure };
    return { state: "stopped" };
  }

  function fail(message: string): LocalDaemonStatus {
    lastFailure = message;
    return { state: "failed", message };
  }

  async function prepareStart(): Promise<string> {
    const candidate = await deps.resolveBinary();
    if (!candidate) {
      const name = deps.binaryName ?? "hoorse";
      throw new Error(`${APP_NAME} couldn't find the ${name} binary in ~/.local/bin or on your PATH.`);
    }
    const refusal = await deps.checkStartable(home);
    if (refusal) throw new Error(refusal);
    return candidate;
  }

  async function adoptOrStart(): Promise<LocalDaemonStatus> {
    lastFailure = null;
    const stored = owner ?? (await deps.owners.read());
    const record = stored?.home === home ? stored : null;
    const running = await deps.readLock(home);
    if (running) {
      if (record && ownsLock(record, running)) {
        await setOwner({ ...record, daemon: { pid: running.pid, startedAt: running.startedAt } });
        return lockStatus(running, "app");
      }
      if (stored) await setOwner(null);
      return lockStatus(running, await unownedStartedBy(running));
    }
    if (stored) await setOwner(null);

    try {
      binary = await prepareStart();
    } catch (error) {
      return fail(firstLine(error));
    }

    const attempt: OwnerRecord = {
      home,
      spawnedAt: new Date(deps.now()).toISOString(),
      daemon: null,
    };
    // Persist intent before spawning: a crash mid-start still leaves a record to adopt.
    await setOwner(attempt);
    deps.onStatus({ state: "starting", startedBy: "app" });
    let result: unknown = null;
    let error: unknown = null;
    try {
      result = await deps.runCli({
        binary,
        args: localDaemonStartArgs({ home, timeoutSeconds: START_TIMEOUT_S }),
        timeoutMs: START_TIMEOUT_S * 1000 + CLI_GRACE_MS,
      });
    } catch (startError) {
      error = startError;
    }
    const lock = await deps.readLock(home);
    // "already_running" means another launcher won the race; only a daemon the CLI reports
    // as started, or one left running by a start that gave up waiting, is this app's.
    const startedHere = isRecord(result)
      ? result.action === "started" && result.pid === lock?.pid
      : lock !== null && ownsLock(attempt, lock);
    if (lock && startedHere) {
      await setOwner({ ...attempt, daemon: { pid: lock.pid, startedAt: lock.startedAt } });
      return lockStatus(lock, "app");
    }
    await setOwner(null);
    if (lock) return lockStatus(lock, await unownedStartedBy(lock));
    return fail(error ? firstLine(error) : "The daemon exited before it was ready.");
  }

  function ensureRunning(): Promise<LocalDaemonStatus> {
    start ??= adoptOrStart().finally(() => {
      start = null;
    });
    return start.then((status) => {
      deps.onStatus(status);
      return status;
    });
  }

  async function checkOwned(): Promise<void> {
    const owned = owner?.daemon;
    if (start || !owned) return;
    const lock = await deps.readLockFile(home);
    // No lock is a stop, and another startedAt is another launch's daemon: neither is a crash.
    if (lock?.startedAt !== owned.startedAt || lock.alive) {
      deadSince = null;
      // A restart's successor: currentStatus records its PID.
      if (lock?.alive && lock.pid !== owned.pid) deps.onStatus(await currentStatus());
      return;
    }
    const now = deps.now();
    deadSince ??= now;
    if (lock.listen === null && now - deadSince < RESTART_GRACE_MS) return;
    if (now - lastRelaunchAt > RELAUNCH_STABLE_MS) relaunches = 0;
    const delay = RELAUNCH_DELAYS_MS[Math.min(relaunches, RELAUNCH_DELAYS_MS.length - 1)] ?? 0;
    if (now < lastRelaunchAt + delay) return;
    relaunches++;
    lastRelaunchAt = now;
    deadSince = null;
    deps.warn?.("The daemon this app started exited; starting it again", {
      pid: lock.pid,
      relaunches,
    });
    await ensureRunning();
  }

  async function resolveStopBinary(): Promise<string> {
    binary ??= await deps.resolveBinary();
    if (!binary)
      throw new Error(`No ${deps.binaryName ?? "hoorse"} binary to stop the daemon with.`);
    return binary;
  }

  return {
    home,
    status: currentStatus,

    ensureRunning,
    async release() {
      // A start that failed is reported to whoever started it; this only waits for it to settle before closing.
      await start?.catch(() => undefined);
      if (!owner) return;
      await setOwner(null);
      deps.onStatus(await currentStatus());
    },

    mayOwnDaemon() {
      return owner !== null || start !== null;
    },

    async stopOwned() {
      // A start that failed is reported to whoever started it; this only waits for it to settle before closing.
      await start?.catch(() => undefined);
      const record = owner;
      if (!record) return "not_owned";
      const lock = await deps.readLock(home);
      if (!lock || !ownsLock(record, lock)) {
        await setOwner(null);
        return "not_owned";
      }
      const identity = { pid: lock.pid, startedAt: lock.startedAt };
      const result = await deps.runCli({
        binary: await resolveStopBinary(),
        args: localDaemonStopArgs({
          home,
          pid: identity.pid,
          startedAt: identity.startedAt,
          timeoutSeconds: STOP_TIMEOUT_S,
        }),
        timeoutMs: STOP_TIMEOUT_S * 1000 + CLI_GRACE_MS,
      });
      await setOwner(null);
      if (isRecord(result) && result.action === "not_owned") {
        deps.onStatus(await currentStatus());
        return "not_owned";
      }
      deps.onStatus({ state: "stopped" });
      return "stopped";
    },
  };
}
