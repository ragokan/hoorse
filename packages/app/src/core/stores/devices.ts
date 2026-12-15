// Settings → Host → Devices: the clients connected to a host now, and what each may do. A
// connection without daemon.read says why instead. Format rows with model/connected-clients.ts.
import { signal, type Accessor } from "nsh";
import type { ConnectionStatus, HostLink } from "../hosts/connection";
import type { ConnectedClientsState } from "../transport";
import type { ServerInfo } from "../types";

/**
 * What the host's latest server_info says about its list (devices-page.tsx `useListable`):
 * `unknown` before any, `unreadable` without `daemon.read`, else `listing`.
 */
export type DevicesListable = "unknown" | "unreadable" | "listing";

export function devicesListable(info: ServerInfo | null): DevicesListable {
  if (!info) return "unknown";
  return info.permissions.includes("daemon.read") ? "listing" : "unreadable";
}

const LOADING: ConnectedClientsState = { status: "loading" };

export interface DevicesApi {
  /** What the host's latest server_info says about its list (tracked). */
  listable: Accessor<DevicesListable>;
  /**
   * The list while retained, online and `listing` (tracked); Loading otherwise, and again after
   * a reconnect until the new snapshot.
   */
  clients: Accessor<ConnectedClientsState>;
  /** Subscribes while any holder retains it (the Devices page while shown). */
  retain(): () => void;
}

/**
 * One host's Devices data. The daemon keeps one subscription per socket; the client shares it, and
 * this subscribes once while retained, online and listing.
 */
export function createDevicesApi(
  link: Pick<HostLink, "transport" | "status" | "serverInfo" | "onStatus" | "onServerInfo">,
): DevicesApi {
  const state = signal<ConnectedClientsState>(LOADING);
  let holders = 0;
  let stop: (() => void) | null = null;
  let stopStatus: (() => void) | null = null;
  let lastInfo: ServerInfo | null = null;

  const listing = () => link.status() === "online" && devicesListable(link.serverInfo()) === "listing";
  const unsubscribe = () => {
    stop?.();
    stop = null;
    state.set(LOADING);
  };
  const reconcile = (_status?: ConnectionStatus) => {
    const info = link.serverInfo();
    const want = holders > 0 && listing();
    // A different daemon's list is never this one's: subscribe again on a new server_info.
    if (stop && (!want || info?.serverId !== lastInfo?.serverId)) unsubscribe();
    lastInfo = info;
    if (!want || stop) return;
    const transport = link.transport;
    if (!transport.observeConnectedClients) {
      state.set({ status: "error", message: "This host can't list its devices." });
      return;
    }
    // Called on the transport: a class-based one (the fixtures') needs its `this`.
    stop = transport.observeConnectedClients((next) => state.set(next));
  };

  return {
    listable: () => devicesListable(link.serverInfo()),
    clients: () => state(),
    retain() {
      holders++;
      if (holders === 1) {
        const offStatus = link.onStatus(reconcile);
        const offInfo = link.onServerInfo?.(() => reconcile()) ?? (() => {});
        stopStatus = () => {
          offStatus();
          offInfo();
        };
      }
      reconcile();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holders--;
        if (holders > 0) return;
        stopStatus?.();
        stopStatus = null;
        unsubscribe();
      };
    },
  };
}
