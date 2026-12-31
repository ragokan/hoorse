// What the shell needs to know about hosts, wired by App.tsx to the Core (src/core). Kept as plain
// accessors so the shell runs without a Core in tests: every host exists, none is online.
import { signal } from "nsh";
import type { ConnectionStatus } from "../core/hosts/connection";

export interface ShellHosts {
  /** Host ids in order, local first (reactive). */
  hostIds: () => readonly string[];
  /** The saved hosts are loaded (reactive). */
  registryLoaded: () => boolean;
  /** Resolves once the saved hosts are loaded. */
  ready: () => Promise<void>;
  /** Some host is connected (reactive): Welcome moves on to New session then. */
  anyHostOnline: () => boolean;
  /** The first connected host in the Core's order (reactive), or null: where New session lands. */
  firstOnlineHostId: () => string | null;
  /** The Core host id of a daemon `serverId` its live link currently reports (connected hosts). */
  hostIdForServerId: (serverId: string) => string | null;
  /**
   * The Core host id of a saved entry carrying this daemon `serverId` (its registry serverId,
   * recorded when it was probed or last connected), or null. Deep links to a saved-but-offline host
   * resolve through it. Absent: no saved host can be named.
   */
  hostIdForSavedServerId?: (serverId: string) => string | null;
  /** A session's folder, for the side panel's scope (reactive). */
  sessionFolder: (hostId: string, sessionId: string) => string | null;
  /** The host runs on this Mac: the local daemon's entry (reactive). Absent: no host is local. */
  isLocalHost?: (hostId: string) => boolean;
  /**
   * The host's connected daemon is the local daemon running now (the desktop file bridge rechecks
   * it before Open in default app). Absent: never.
   */
  confirmLocalHost?: (hostId: string) => Promise<boolean>;
  /** The host's name for people: its saved label, else its daemon's hostname (reactive). Absent: the host id. */
  hostLabel?: (hostId: string) => string;
  /** The host's connection now (reactive), or null for an unknown host. Absent: none known. */
  connection?: (hostId: string) => HostConnectionState | null;
  /** Reconnects now. Absent: nothing to do. */
  retryHost?: (hostId: string) => void;
  /**
   * Whether `path` (relative to `folder`, or absolute) is a folder on the host: listing it works.
   * Absent: paths without a trailing slash open as files.
   */
  isDirectory?: (hostId: string, folder: string, path: string) => Promise<boolean>;
  /**
   * The address Zed reaches a remote host over SSH by (reactive): the hostname of its first
   * saved address that isn't this Mac (`sshHostForRoutes`); null for the local host or none. Absent: none.
   */
  sshHost?: (hostId: string) => string | null;
}

/** A host's connection (Core's `HostLink` status). */
export type HostConnectionStatus = ConnectionStatus;

/** Formats a host connection status as a display label. */
export function formatConnectionStatus(status: HostConnectionStatus): string {
  switch (status) {
    case "online":
      return "Online";
    case "connecting":
      return "Connecting";
    case "offline":
      return "Offline";
    case "error":
      return "Error";
    case "idle":
      return "Idle";
  }
}

export interface HostConnectionState {
  status: HostConnectionStatus;
  /** The last connection error's text, if any. */
  lastError: string | null;
}

const fallback: ShellHosts = {
  hostIds: () => [],
  registryLoaded: () => true,
  ready: () => Promise.resolve(),
  anyHostOnline: () => false,
  firstOnlineHostId: () => null,
  hostIdForServerId: () => null,
  sessionFolder: () => null,
};

const current = signal<ShellHosts | null>(null);

/**
 * What a folder the system handed the app (`open -a Hoorse /path`, Application's openFiles) opens
 * through: `openFolder` (the add-project feature's host chooser → new session in the folder, set
 * by `registerFeatures`), or null for the shell's fallback (the local host, else the only host).
 * `isDirectory` is the folder test; absent, the shell stats the path itself.
 */
import type { Route } from "./navigation/routes";

export interface FolderOpenDeps {
  /**
   * Opens `path` (the host chooser): `navigateTo(route)` shows it in the window, which it brings
   * back when it is closed.
   */
  openFolder: ((path: string, navigateTo: (route: Route) => void) => void) | null;
  isDirectory?: (path: string) => Promise<boolean>;
}

let folderOpen: FolderOpenDeps | null = null;

/** Sets the folder-open deps (`registerFeatures` does, with its Core); null clears them. */
export function configureFolderOpen(deps: FolderOpenDeps | null): void {
  folderOpen = deps;
}

/** The folder-open deps now, or null when no feature registered them. */
export function folderOpenDeps(): FolderOpenDeps | null {
  return folderOpen;
}

/** Connects the shell to the app's hosts (`startShell` does: `configureHosts(coreHosts(core))`). */
export function configureHosts(hosts: ShellHosts): void {
  current.set(hosts);
}

export function shellHosts(): ShellHosts {
  return current() ?? fallback;
}

/** Whether `hostId` names a host the app knows. Without configured hosts every id does. */
export function hostExists(hostId: string): boolean {
  const hosts = current();
  return hosts ? hosts.hostIds().includes(hostId) : true;
}

/**
 * The Core host a daemon `serverId` names: the live link's, else the saved entry's (saved, not connected
 * yet), else the host whose id it is. Null while nothing names it. Deep links and notification presses both
 * resolve through it.
 */
export function hostIdForServerId(serverId: string): string | null {
  const hosts = shellHosts();
  return (
    hosts.hostIdForServerId(serverId) ??
    hosts.hostIdForSavedServerId?.(serverId) ??
    (hostExists(serverId) ? serverId : null)
  );
}

export function registryLoaded(): boolean {
  return shellHosts().registryLoaded();
}