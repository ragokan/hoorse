// What the settings and hosts screens show about a Core host: its name, connection status, address and
// daemon version (the host profile and host runtime snapshot, read from core's HostStore).
import type { ConnectionStatus, Core, HostStore } from "../../core";
import { appVersion, formatConnectionStatus } from "../../app";

export type HostConnectionStatus = "online" | "connecting" | "offline" | "error";

/** core's link status as the host runtime status (`idle` reads as offline). */
export function hostConnectionStatus(status: ConnectionStatus): HostConnectionStatus {
  if (status === "online" || status === "connecting" || status === "error") return status;
  return "offline";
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

/**
 * The version hosts are compared with: this app's own (nsh.json, the
 * daemon's release line), without a leading `v`.
 */
export function compareClientVersion(): string | null {
  return normalizeVersion(appVersion());
}

/** The daemon refused the password, or wants one (the link's `authFailure`, host-runtime `authFailureReason`). */
export function passwordRequired(host: HostStore): boolean {
  return (host.link.authFailure?.() ?? null) !== null;
}

export interface HostVersionStatus {
  /** The host's version while it is online or refused as another release, otherwise how this device is reaching it. */
  text: string;
  passwordRequired: boolean;
  isMismatch: boolean;
}

/** What Saved hosts and About say about one host's version, so the two agree. */
export function hostVersionStatus(host: HostStore, client: string | null = compareClientVersion()): HostVersionStatus {
  const status = hostConnectionStatus(host.link.status());
  const needsPassword = passwordRequired(host);
  // A daemon of another release is refused, so its version comes from the refusal.
  const version = status === "online" ? hostVersion(host) : (host.link.refusedDaemonVersion?.() ?? null);
  const isMismatch = version !== null && client !== null && version !== client;
  // An offline host is off, not broken: its status stays muted. A refused password is the one state the user can act on.
  let text = formatConnectionStatus(status);
  if (needsPassword) text = "Password needed";
  else if (version) text = `v${version}`;
  return { text, passwordRequired: needsPassword, isMismatch };
}
