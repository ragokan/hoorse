import "@hoorse/protocol/arktype.config";
import { type } from "arktype";

export const DAEMON_PID_FILE = "hoorse.pid";
export const LOCAL_CREDENTIAL_FILE = "local-credential";

// Readers observe these fields; the server separately requires its producer metadata.
export const DaemonLockObservationSchema = type({
  pid: "number.integer > 0 & number.safe",
  startedAt: "string",
  listen: "string | null",
  "serverId?": "string | null",
});

export interface DaemonProcessIdentity {
  pid: number;
  startedAt: string;
}

export function isSameDaemonIdentity(
  left: DaemonProcessIdentity,
  right: DaemonProcessIdentity,
): boolean {
  return left.pid === right.pid && left.startedAt === right.startedAt;
}

export function isLocalDaemonCredential(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

// `uptime()` reports whole seconds on some platforms, so the derived boot instant carries
// about a second of error. This covers that resolution and nothing more: every extra second
// is a window in which a lock written just before a reboot still reads as current.
const BOOT_INSTANT_TOLERANCE_MS = 5_000;

function precedesThisBoot(startedAt: string, uptimeSeconds: number): boolean {
  const stamped = Date.parse(startedAt);
  if (Number.isNaN(stamped)) return false;
  return stamped < Date.now() - uptimeSeconds * 1000 - BOOT_INSTANT_TOLERANCE_MS;
}

/**
 * Whether a record stamped with `startedAt` was written during the current boot. Daemon locks
 * use this rule to reject stale process identities. `uptimeSeconds` is `os.uptime()`.
 */
export function writtenDuringThisBoot(
  stamp: { startedAt: string },
  uptimeSeconds: number,
): boolean {
  return !precedesThisBoot(stamp.startedAt, uptimeSeconds);
}

/**
 * The CLI calls a desktop app starts and stops its own local daemon with. One definition, so
 * the `hoorse-beta` guard is tested against exactly what the app sends.
 */
export function localDaemonStartArgs(input: { home: string; timeoutSeconds: number }): string[] {
  return [
    "daemon",
    "start",
    "--home",
    input.home,
    "--timeout",
    String(input.timeoutSeconds),
    "--json",
  ];
}

export function localDaemonStopArgs(input: {
  home: string;
  pid: number;
  startedAt: string;
  timeoutSeconds: number;
}): string[] {
  return [
    "daemon",
    "stop",
    "--home",
    input.home,
    "--expected-pid",
    String(input.pid),
    "--expected-started-at",
    input.startedAt,
    "--timeout",
    String(input.timeoutSeconds),
    "--json",
  ];
}
