// Main's status pushes (`onLocalDaemonStatus`, the source's `local-daemon-status` event) written to the
// status query, and the host of a daemon that came up checked now instead of after its backoff.
import { cleanup } from "nsh";
import type { Core } from "../../../core";
import { onLocalDaemonStatus, localDaemonAvailable } from "./local-daemon-native";
import { parseLocalDaemonStatus, setLocalDaemonStatusData } from "./local-daemon-status";

/**
 * host-runtime.ts `retryHost(serverId)`: check the host with this server ID now. The source finds it
 * among the saved hosts, "This computer" saved with its serverId. Core's local host keeps none until it
 * first connects in this launch: it follows discovery, the lock in the home the controller resolved
 * (hosts/discovery.ts `setLocalDaemonHome`), so it is this daemon's host whatever it last knew. A
 * launch that found no daemon thus dials the moment the daemon it started listens. A connected host
 * stays as it is (`DaemonClient.connect` and `ensureConnected` do nothing on a live socket).
 */
export function retryLocalDaemonHost(core: Pick<Core, "hosts"> | null | undefined, serverId: string): void {
  for (const host of core?.hosts() ?? []) {
    if (host.entry().kind === "local" || host.serverId() === serverId) host.link.retry();
  }
}

function useLocalDaemonStatusEvents(core: Core | null | undefined): void {
  if (!localDaemonAvailable()) return;
  const unlisten = onLocalDaemonStatus((payload) => {
    const status = parseLocalDaemonStatus(payload);
    if (!status) return;
    setLocalDaemonStatusData(status);
    // The window opened while the daemon started; check its host now instead of after backoff.
    if (status.state === "running" && status.serverId) {
      retryLocalDaemonHost(core, status.serverId);
    }
  });
  cleanup(unlisten);
}

/**
 * Desktop only: the daemon Hoorse runs while it is open. The Core is a prop, not the context
 * (a service renders outside the window content, whose Provider swaps on a reload after the
 * new registrations mount).
 */
export function LocalDaemonListener(props: { core: Core | null | undefined }) {
  useLocalDaemonStatusEvents(props.core);
  return null;
}