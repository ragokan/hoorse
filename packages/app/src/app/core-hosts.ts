// The shell's view of the Core's hosts (src/core): which exist, whether one is online, a session's
// folder, a daemon serverId's host id.
import { signal, type Signal } from "nsh";
import { discoverLocalDaemon, hostRoutes, type Core } from "../core";
import { sshHostForRoutes } from "./headers/editor-plan";
import type { ShellHosts } from "./hosts";

export function coreHosts(core: Core): ShellHosts {
  const loaded = signal(false);
  const ready = (core.registry?.ready ?? Promise.resolve()).then(
    () => loaded.set(true),
    () => loaded.set(true),
  );
  return {
    hostIds: () => core.hosts().map((host) => host.id),
    registryLoaded: () => loaded(),
    ready: () => ready,
    anyHostOnline: () => core.hosts().some((host) => host.connected()),
    firstOnlineHostId: () => core.hosts().find((host) => host.connected())?.id ?? null,
    hostIdForServerId: (serverId) =>
      core.hosts().find((host) => host.link.serverInfo()?.serverId === serverId)?.id ?? null,
    hostIdForSavedServerId: (serverId) =>
      core.hosts().find((host) => host.entry().serverId === serverId)?.id ?? null,
    sessionFolder: (hostId, sessionId) => core.host(hostId)?.session(sessionId)?.location.directory ?? null,
    sshHost: (hostId) => {
      const entry = core.host(hostId)?.entry();
      if (!entry || entry.kind !== "remote") return null;
      return sshHostForRoutes(hostRoutes(entry)?.routes ?? []);
    },
    isLocalHost: (hostId) => core.host(hostId)?.entry().kind === "local",
    // The running local daemon's serverId (its pid file) must be the one this host is connected to.
    async confirmLocalHost(hostId) {
      const host = core.host(hostId);
      if (!host || host.entry().kind !== "local" || !host.connected()) return false;
      const connected = host.link.serverInfo()?.serverId;
      if (!connected) return false;
      const running = await discoverLocalDaemon().catch(() => null);
      return running?.serverId === connected;
    },
    hostLabel: (hostId) => core.host(hostId)?.name() ?? hostId,
    connection(hostId) {
      const host = core.host(hostId);
      return host ? { status: host.link.status(), lastError: host.link.error() } : null;
    },
    retryHost: (hostId) => core.host(hostId)?.link.retry(),
    async isDirectory(hostId, folder, path) {
      const host = core.host(hostId);
      if (!host) return false;
      // Outside the folder (absolute, or under ~) the daemon refuses to list: it says what the path is, asked
      // from the disk root. A host that can't answer (an older daemon) leaves the link a file.
      if (path.startsWith("/") || path === "~" || path.startsWith("~/"))
        return (await host.files.stat("/", path).catch(() => null)) === "directory";
      // The daemon refuses to list the disk root and the host's home (a refusal it logs as an error): a session
      // started in either has nothing to ask, and its links stay files.
      const trimmed = folder.replace(/[\\/]+$/, "");
      if (/^([A-Za-z]:)?$/.test(trimmed) || trimmed === (await host.homeDirectory())?.replace(/[\\/]+$/, "")) return false;
      // Listing is the folder test: a dotted name can be either, and a file or a
      // missing path is refused.
      try {
        await host.files.list(folder, path);
        return true;
      } catch {
        return false;
      }
    },
  };
}

/**
 * `coreHosts` over whichever Core `get()` returns now (tracked): the shell's hosts across a
 * Cmd+R reload, which swaps the Core under a stable shell (root.tsx). `registryLoaded` is the
 * current Core's own loaded flag (per Core, above); `ready` is its registry's promise.
 */
export function coreHostsSource(get: () => Core): ShellHosts {
  // Each Core's loaded flag is its own, keyed by the Core in a WeakMap: a previous Core's
  // registry resolving after a swap must not read loaded for the current Core, whose hosts have
  // not loaded yet. The root's gone-host clear keys on this (root.tsx), so it can never fire
  // against a Core that has not loaded its hosts.
  const loadedByCore = new WeakMap<Core, Signal<boolean>>();
  const loadedFor = (core: Core): Signal<boolean> => {
    const existing = loadedByCore.get(core);
    if (existing) return existing;
    const loaded = signal(false);
    loadedByCore.set(core, loaded);
    void (core.registry?.ready ?? Promise.resolve()).then(
      () => loaded.set(true),
      () => loaded.set(true),
    );
    return loaded;
  };
  // `coreHosts` builds the whole host object (a loaded flag, a registry promise): once per Core, not per call, since
  // every host question the shell asks goes through here (an action's `when`, a route's side panel scope).
  let cached: { core: Core; hosts: ShellHosts } | undefined;
  const delegate = (): ShellHosts => {
    const core = get();
    if (cached?.core !== core) cached = { core, hosts: coreHosts(core) };
    return cached.hosts;
  };
  return {
    hostIds: () => delegate().hostIds(),
    registryLoaded: () => loadedFor(get())(),
    ready: () => get().registry?.ready ?? Promise.resolve(),
    anyHostOnline: () => delegate().anyHostOnline(),
    firstOnlineHostId: () => delegate().firstOnlineHostId(),
    hostIdForServerId: (serverId) => delegate().hostIdForServerId(serverId),
    hostIdForSavedServerId: (serverId) => delegate().hostIdForSavedServerId?.(serverId) ?? null,
    sessionFolder: (hostId, sessionId) => delegate().sessionFolder(hostId, sessionId),
    isLocalHost: (hostId) => delegate().isLocalHost?.(hostId) ?? false,
    confirmLocalHost: (hostId) => delegate().confirmLocalHost?.(hostId) ?? Promise.resolve(false),
    hostLabel: (hostId) => delegate().hostLabel?.(hostId) ?? hostId,
    connection: (hostId) => delegate().connection?.(hostId) ?? null,
    retryHost: (hostId) => delegate().retryHost?.(hostId),
    isDirectory: (hostId, folder, path) => delegate().isDirectory?.(hostId, folder, path) ?? Promise.resolve(false),
    sshHost: (hostId) => delegate().sshHost?.(hostId) ?? null,
  };
}