// The "Daemon out of date" callout's source: watches ONE host — the active one — and shows the callout
// through the shell's sidebar-callout registry while that host's daemon is older than the app (the model's
// resolveDaemonOutdatedCallout, priority 250, dismissal keyed by server id + daemon version).
// Mounted by <Sidebar>; renders nothing. The last-session selection it reads is reconciled at
// the root (ShellServices in src/app/root.tsx), including while this source is unmounted, so
// here it only reads.
import { effect } from "nsh";
import { lastSessionSelection, MIN_DAEMON_VERSION, showSidebarCallout } from "../../app";
import type { Core, HostStore } from "../../core";
import { orderHostsLocalFirst } from "../../ui";

/**
 * The host the callout watches (types/host-connection.ts resolveActiveHostServerId): the last
 * session's host when it is still saved, else this Mac's daemon, else the first host with the
 * local one first (orderHostsLocalFirst). `selectedHostId` is the selection's Core host id.
 */
export function resolveDaemonOutdatedHost(hosts: readonly HostStore[], selectedHostId: string | null): HostStore | null {
  return (
    hosts.find((host) => host.id === selectedHostId) ??
    hosts.find((host) => host.isLocal()) ??
    orderHostsLocalFirst(hosts)[0] ??
    null
  );
}

export function DaemonOutdatedCalloutSource(props: { core: Core }) {
  const core = props.core;
  effect(() => {
    const host = resolveDaemonOutdatedHost(core.hosts(), lastSessionSelection()?.serverId ?? null);
    if (!host) return;
    const descriptor = host.daemonOutdated(MIN_DAEMON_VERSION);
    if (!descriptor) return;
    // The effect's cleanup is the remover (the source's useEffect return): showing ends when the
    // host, its label or its daemon version changes, or this unmounts. Dismissing records the
    // descriptor's key in the registry, so it stays dismissed until the version changes.
    return showSidebarCallout({ ...descriptor, native: true });
  });
  return null;
}
