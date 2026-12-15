// Node's `readFile`, `process.kill(pid, 0)` and `os.uptime()` are the native module's (`LockReader`), so a headless
// run reads its fake's lock.
import { join } from "path";
import { ArkErrors } from "arktype/runtime";
import {
  DAEMON_PID_FILE,
  DaemonLockObservationSchema,
  isSameDaemonIdentity,
  writtenDuringThisBoot,
} from "@hoorse/protocol/local-daemon";

export interface DaemonLock {
  pid: number;
  startedAt: string;
  /** Null while the daemon runs but isn't listening yet. */
  listen: string | null;
  serverId: string | null;
}

/** What reading a lock needs of the system. */
export interface LockReader {
  /** The file's text, or null when there is none; rejects otherwise. */
  readTextFile(path: string): Promise<string | null>;
  /** `kill(pid, 0)` succeeds or is refused with EPERM. */
  pidRunning(pid: number): boolean;
  /** `os.uptime()`, in seconds. */
  uptime(): number;
}

export const isSameDaemon = isSameDaemonIdentity;

const READ_ATTEMPTS = 5;
const READ_RETRY_MS = 50;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The lock of the daemon running for `home`, or null when none runs. */
export async function readLiveDaemonLock(home: string, system: LockReader): Promise<DaemonLock | null> {
  const lock = await readDaemonLock(home, system);
  if (!lock?.alive) return null;
  return { pid: lock.pid, startedAt: lock.startedAt, listen: lock.listen, serverId: lock.serverId };
}

/** The lock in `home` and whether its daemon still runs: a crash leaves the lock behind. */
export async function readDaemonLock(
  home: string,
  system: LockReader,
): Promise<(DaemonLock & { alive: boolean }) | null> {
  const lockPath = join(home, DAEMON_PID_FILE);
  for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
    const raw = await system.readTextFile(lockPath);
    if (raw === null) return null;
    // The daemon creates the file, then writes it; retry an empty or partial read.
    let parsed: typeof DaemonLockObservationSchema.infer | null = null;
    try {
      const result = DaemonLockObservationSchema(JSON.parse(raw));
      parsed = result instanceof ArkErrors ? null : result;
    } catch {
      parsed = null;
    }
    if (parsed) {
      if (!writtenDuringThisBoot(parsed, system.uptime())) return null;
      return {
        pid: parsed.pid,
        startedAt: parsed.startedAt,
        listen: parsed.listen,
        serverId: parsed.serverId ?? null,
        alive: system.pidRunning(parsed.pid),
      };
    }
    await delay(READ_RETRY_MS);
  }
  return null;
}
