// Core keeps its own answer for every host row (`HostStore.isLocal()`, hosts/discovery.ts
// `localDaemonServerId`: the same lock, read in the home the controller resolved); this is the source's
// hook for the Mac app's Settings, from what main reports.
import type { Core } from "../../../core";
import { localDaemonAvailable } from "./local-daemon-native";
import { useLocalDaemonReportedId } from "./local-daemon-status";

/**
 * This computer's daemon is the saved host whose server ID main reports for the running local
 * daemon. The saved address does not decide it: a migrated or moved host stays local, and a host
 * saved as localhost that is another daemon (an SSH tunnel) does not become local.
 */
function localDaemonHostId(
  hosts: readonly { serverId: string | null }[],
  reported: readonly (string | null)[],
): string | null {
  return reported.find((id) => id && hosts.some((host) => host.serverId === id)) ?? null;
}

export function useLocalDaemonServerId(core: Core | null | undefined): () => string | null {
  const reported = useLocalDaemonReportedId();
  return () => {
    if (!localDaemonAvailable() || !core) return null;
    const hosts = core.hosts().map((host) => ({ serverId: host.serverId() }));
    const { serverId, hostId } = reported();
    // Hoorse - Daemonless saves This computer under the plugin's ID once it has one.
    return localDaemonHostId(hosts, [serverId, hostId]);
  };
}
