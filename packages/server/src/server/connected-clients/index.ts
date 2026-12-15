import {
  MAX_CONNECTED_CLIENTS,
  type ConnectedClient,
  type ConnectedClientRoute,
  type HelloClientInfo,
} from "@hoorse/protocol/connected-clients";
import { plainLabel } from "@hoorse/protocol/hidden-characters";
import type { DaemonPermission } from "@hoorse/protocol/messages";
import { createListenerSet } from "@hoorse/protocol/listener-set";
import { classifyPeerAddress } from "../listen/network-addresses.js";

/** Where a client's socket came from, as the upgrade saw it. */
export interface ClientSocketPath {
  peer: "loopback" | "local_ipc" | "external";
  remoteAddress?: string;
  encrypted?: boolean;
}

/** A client connection as the WebSocket server holds it; the listing copies only safe fields. */
export interface ConnectedClientRecord {
  id: string;
  current: boolean;
  /** Said check in hello and has sent nothing but ping since. */
  check: boolean;
  clientType: ConnectedClient["clientType"];
  clientInfo: HelloClientInfo | null;
  appVersion: string | null;
  permissions: readonly DaemonPermission[];
  connectedAt: number;
  sockets: number;
  path: ClientSocketPath | null;
}

export function describeClientRoute(path: ClientSocketPath | null): {
  route: ConnectedClientRoute;
  encrypted: boolean;
} {
  const encrypted = path?.encrypted === true;
  if (!path || path.peer !== "external" || !path.remoteAddress)
    return { route: encrypted ? "tunnel" : "local", encrypted };
  const kind = classifyPeerAddress(path.remoteAddress);
  if (kind === "loopback") return { route: encrypted ? "tunnel" : "local", encrypted };
  return { route: kind, encrypted };
}

/** A label the client chose, as one plain line, or null when nothing visible is left. */
function text(value: string | null | undefined): string | null {
  const plain = value ? plainLabel(value) : "";
  return plain ? plain : null;
}

/**
 * The Devices page's list: every client connection, tools such as `hoorse` commands included,
 * except a check that has only read `server_info`: it closes once answered and would otherwise
 * linger through the reconnect hold. The caller comes first, then live connections before ones waiting to
 * reconnect, oldest first, cut to what a reader accepts.
 */
export function listConnectedClients(records: Iterable<ConnectedClientRecord>): ConnectedClient[] {
  const clients: ConnectedClient[] = [];
  for (const record of records) {
    if (record.check && !record.current) continue;
    clients.push({
      id: record.id,
      current: record.current,
      name: text(record.clientInfo?.name),
      platform: text(record.clientInfo?.platform),
      osVersion: text(record.clientInfo?.osVersion),
      clientType: record.clientType,
      appVersion: text(record.appVersion),
      ...describeClientRoute(record.path),
      permissions: [...record.permissions],
      connectedAt: record.connectedAt,
      sockets: record.sockets,
    });
  }
  return clients
    .sort(
      (a, b) =>
        Number(b.current) - Number(a.current) ||
        Number(b.sockets > 0) - Number(a.sockets > 0) ||
        a.connectedAt - b.connectedAt,
    )
    .slice(0, MAX_CONNECTED_CLIENTS);
}

/** Coalesces a burst of connection changes, such as a reconnect's close and hello, into one. */
export class ConnectedClientsNotifier {
  private readonly listeners = createListenerSet();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly delayMs = 100) {}

  observe(listener: () => void): () => void {
    return this.listeners.subscribe(listener);
  }

  notify(): void {
    if (this.timer || this.listeners.size === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.listeners.notify();
    }, this.delayMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.listeners.clear();
  }
}
