// Core keeps its own answer for every host row (`HostStore.isLocal()`, hosts/discovery.ts
// `localDaemonServerId`: the same lock, read in the home the controller resolved); this is the
// hook for the Mac app's Settings, from what the controller reports.
import type { Core } from "../../../core";
import { localDaemonAvailable } from "./local-daemon-native";
import { useLocalDaemonReportedId } from "./local-daemon-status";

/**
 * This computer's daemon is the saved host whose server ID the controller reports for the running
 * local daemon. The saved address does not decide it: a migrated or moved host stays local, and a
 * host saved as localhost that is another daemon (an SSH tunnel) does not become local.
 */
export function useLocalDaemonServerId(core: Core | null | undefined): () => string | null {
  const reported = useLocalDaemonReportedId();
  return () => {
    if (!localDaemonAvailable() || !core) return null;
    const id = reported();
    return id && core.hosts().some((host) => host.serverId() === id) ? id : null;
  };
}
