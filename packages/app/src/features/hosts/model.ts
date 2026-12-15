// What the settings and hosts screens show about a Core host: its name, connection status, address and
// daemon version (the source's HostProfile + host runtime snapshot, read from core's HostStore).
import type { ConnectionStatus, Core, HostStore } from "../../core";

export { hostAddress } from "../../core";
import { appVersion } from "../../app";

export type HostConnectionStatus = "online" | "connecting" | "offline" | "error";

/** core's link status as the source's host runtime status (`idle` reads as offline). */
export function hostConnectionStatus(status: ConnectionStatus): HostConnectionStatus {
  if (status === "online" || status === "connecting" || status === "error") return status;
  return "offline";
}

/** utils/daemons.ts formatConnectionStatus. */
export function formatConnectionStatus(status: HostConnectionStatus): string {
  switch (status) {
    case "online":
      return "Online";
    case "connecting":
      return "Connecting";
    case "error":
      return "Error";
    default:
      return "Offline";
  }
}

export function isLocalHost(host: HostStore): boolean {
  return host.entry().kind === "local";
}

/** The host's name for people (`HostStore.name()`): its label, else its daemon's hostname. */
export function hostLabel(host: HostStore): string {
  return host.name();
}

/** `ws://box.local:3737/ws` → `box.local:3737`. */
/** Local first, then the rest in their order (useSortedHosts). */
export function sortedHosts(core: Core | null): HostStore[] {
  if (!core) return [];
  const hosts = core.hosts();
  return [...hosts.filter(isLocalHost), ...hosts.filter((h) => !isLocalHost(h))];
}

/** The daemon version a host reports, without a leading `v`. */
export function hostVersion(host: HostStore): string | null {
  const version = host.link.serverInfo()?.version;
  const trimmed = version?.trim();
  return trimmed ? trimmed.replace(/^v/i, "") : null;
}

export const VERSION_MISMATCH = "Version differs from this device";

const normalizeVersion = (version: string | null | undefined) => version?.trim().replace(/^v/i, "") || null;

// A test's or a host's own choice of the version to compare with; `undefined` follows the app.
let clientOverride: string | null | undefined;
/** Overrides the version hosts are compared with (`null` turns the mismatch row off; `undefined` restores the app's). */
export function setClientVersionForCompare(version: string | null | undefined): void {
  clientOverride = version === undefined ? undefined : normalizeVersion(version);
}
/**
 * The version hosts are compared with (host-version.ts resolveClientVersion): this app's own (nsh.json, the
 * daemon's release line), without a leading `v`.
 */
export function compareClientVersion(): string | null {
  return clientOverride !== undefined ? clientOverride : normalizeVersion(appVersion());
}

/** The daemon refused the password, or wants one (the link's `authFailure`, host-runtime `authFailureReason`). */
export function passwordRequired(host: HostStore): boolean {
  return (host.link.authFailure?.() ?? null) !== null;
}

export interface HostVersionStatus {
  /** The host's version while it is online, otherwise how this device is reaching it. */
  text: string;
  passwordRequired: boolean;
  isMismatch: boolean;
}

/** host-version.ts useHostVersionStatus: what Saved hosts and About say about one host's version, so the two agree. */
export function hostVersionStatus(host: HostStore, client: string | null = compareClientVersion()): HostVersionStatus {
  const status = hostConnectionStatus(host.link.status());
  const needsPassword = passwordRequired(host);
  const version = status === "online" ? hostVersion(host) : null;
  const isMismatch = version !== null && client !== null && version !== client;
  // An offline host is off, not broken: its status stays muted. A refused password is the one state the user can act on.
  let text = formatConnectionStatus(status);
  if (needsPassword) text = "Password needed";
  else if (version) text = `v${version}`;
  return { text, passwordRequired: needsPassword, isMismatch };
}
