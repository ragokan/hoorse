// A host's availability for the sidebar's host callouts (ready, connecting, unavailable, an
// unsupported OpenCode version, a refused event subscription, a failed session read) and the
// daemon-outdated callout. Covers the sidebar availability logic, the OpenCode unavailable/starting
// error check, and the daemon-outdated callout resolution.
import { APP_NAME } from "../native/app-channel";
import type { EventsTunnelState } from "../transport";

export type HostAvailability =
  | "ready"
  | "disconnected"
  | "connecting"
  | "loading"
  | "unavailable"
  | "version"
  | "refused"
  | "error";

/**
 * The sidebar callout needs a message only for problems on a reachable host. A disconnected host
 * (a closed laptop, a lost network) is expected and gets none.
 */
export const HOST_AVAILABILITY_MESSAGES: Partial<Record<HostAvailability, string>> = {
  unavailable: "OpenCode is unavailable",
  version: "OpenCode version is not supported",
  refused: "OpenCode session subscription failed",
  error: "Could not load sessions",
};

/** What Retry does: send a refused event subscription again, or read the sessions again. */
export type HostRetryAction = "events" | "refresh";

/**
 * What Retry can do, or null where nothing the app does would help: a version that is too old
 * needs an update, a host that is away returns by itself, and while the daemon reports OpenCode
 * down it brings the stream back itself.
 */
export function hostRetryAction(availability: HostAvailability, tunnel: EventsTunnelState | null): HostRetryAction | null {
  if (availability === "refused") return "events";
  if (availability !== "unavailable" && availability !== "error") return null;
  const events = tunnel?.events.status;
  return events === "upstream_down" || events === "disconnected" ? null : "refresh";
}

/** The connection's status as the host runtime names it (HostLink statuses). */
type ConnectionStatus = "idle" | "connecting" | "online" | "offline" | "error";

const CONNECTION_STATES = {
  idle: "connecting",
  connecting: "connecting",
  offline: "disconnected",
  error: "disconnected",
} as const;

/**
 * The host's availability. `snapshot` is the session catalog's read: `phase` "ready", "syncing",
 * "error" (with the read's `error`) or anything else (not read yet); `sessionID` names an open
 * session whose own read failed (its pane says so; the sidebar adds nothing).
 */
export function hostAvailability(input: {
  connectionStatus: ConnectionStatus;
  snapshot: { phase: string; error?: unknown; sessionID?: string } | null;
  tunnel: EventsTunnelState | null;
}): HostAvailability {
  if (input.connectionStatus !== "online") return CONNECTION_STATES[input.connectionStatus];
  const events = input.tunnel?.events;
  if (input.tunnel?.versionMismatch || (events?.status === "failed" && events.error.code === "version_mismatch"))
    return "version";
  if (events?.status === "upstream_down" || events?.status === "disconnected") return "unavailable";
  if (events?.status === "failed") return "refused";
  const snapshot = input.snapshot;
  if (snapshot?.phase === "error") {
    if (isOpenCodeUnavailableOrStarting(snapshot.error)) return "unavailable";
    return snapshot.sessionID ? "ready" : "error";
  }
  if (snapshot?.phase === "ready") return "ready";
  if (snapshot?.phase === "syncing") return "loading";
  return "connecting";
}

/** The daemon could not reach OpenCode (looks along `cause`s: transports wrap the daemon's error). */
export function isOpenCodeUnavailable(error: unknown): boolean {
  return hasErrorCode(error, "opencode_unavailable");
}

/** Pending activation, or an OpenCode stopped from Settings: temporarily unavailable. */
export function isOpenCodeUnavailableOrStarting(error: unknown): boolean {
  return (
    isOpenCodeUnavailable(error) || hasErrorCode(error, "location_not_ready") || hasErrorCode(error, "opencode_stopped")
  );
}

function hasErrorCode(error: unknown, code: string): boolean {
  let current = error;
  for (let depth = 0; depth < 4 && typeof current === "object" && current !== null; depth++) {
    if ("code" in current && (current as { code?: unknown }).code === code) return true;
    current = "cause" in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return false;
}

// ---- daemon out of date ----

interface ParsedVersion {
  core: [number, number, number];
  prerelease: string[];
}

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/i;
const NUMERIC_IDENTIFIER = /^\d+$/;

function parseVersion(value: string | null | undefined): ParsedVersion | null {
  const match = value?.trim().match(VERSION_PATTERN);
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

function compareIdentifiers(left: string, right: string): number {
  const isLeftNumeric = NUMERIC_IDENTIFIER.test(left);
  const isRightNumeric = NUMERIC_IDENTIFIER.test(right);
  if (isLeftNumeric && isRightNumeric) return Number(left) - Number(right);
  if (isLeftNumeric) return -1;
  if (isRightNumeric) return 1;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** Semver precedence: a prerelease sorts before its release (0.12.0-beta.1 < 0.12.0). */
function compareVersions(left: ParsedVersion, right: ParsedVersion): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = left.core[index]! - right.core[index]!;
    if (difference !== 0) return difference;
  }
  if (left.prerelease.length === 0 || right.prerelease.length === 0) return right.prerelease.length - left.prerelease.length;
  const sharedLength = Math.min(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < sharedLength; index += 1) {
    const difference = compareIdentifiers(left.prerelease[index]!, right.prerelease[index]!);
    if (difference !== 0) return difference;
  }
  return left.prerelease.length - right.prerelease.length;
}

/** Whether a daemon's `version` is `minimum` or later (both semver; a prerelease is earlier). False for no known version. */
export function daemonVersionAtLeast(version: string | null, minimum: string): boolean {
  return (compareSemver(version, minimum) ?? -1) >= 0;
}

export function compareSemver(left: string | null, right: string): number | null {
  const a = parseVersion(left);
  const b = parseVersion(right);
  return a && b ? compareVersions(a, b) : null;
}

function formatVersion(version: ParsedVersion): string {
  const core = version.core.join(".");
  return version.prerelease.length > 0 ? `${core}-${version.prerelease.join(".")}` : core;
}

export interface DaemonOutdatedCallout {
  id: "daemon-outdated";
  /** Dismissing it hides it until the daemon's version changes. */
  dismissalKey: string;
  priority: number;
  title: string;
  description: string[];
  testID: string;
}

/** The "Daemon out of date" callout: the daemon is older than this app (both semver), else null. */
export function resolveDaemonOutdatedCallout(input: {
  serverId: string;
  hostLabel: string;
  appVersion: string | null;
  daemonVersion: string | null;
}): DaemonOutdatedCallout | null {
  const app = parseVersion(input.appVersion);
  const daemon = parseVersion(input.daemonVersion);
  if (!app || !daemon || compareVersions(daemon, app) >= 0) return null;
  return {
    id: "daemon-outdated",
    dismissalKey: `daemon-outdated:${input.serverId}:${formatVersion(daemon)}`,
    priority: 250,
    title: "Daemon out of date",
    description: [
      `${input.hostLabel} runs daemon v${formatVersion(daemon)}. This app is v${formatVersion(app)}.`,
      `Update the ${APP_NAME} binary on that computer, then restart the daemon.`,
    ],
    testID: "daemon-outdated-callout",
  };
}
