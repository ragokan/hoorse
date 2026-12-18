import net from "node:net";
import {
  listNetworkAddresses,
  selectAutoListenAddresses,
  type NetworkAddress,
  type NetworkInterfaceTable,
} from "./network-addresses.js";
import { getErrorMessage } from "@hoorse/protocol/error-utils";

/** The part of a `Bun.serve` server the listener set drives. */
export interface ListenerHandle {
  readonly port: number | undefined;
  stop(closeActiveConnections?: boolean): Promise<void> | void;
}

interface ListenerLogger {
  info(context: object, message: string): void;
  warn(context: object, message: string): void;
}

export interface AutoListenersOptions {
  /** 0 lets loopback pick a port; every other address then uses the same one. */
  port: number;
  readInterfaces(): NetworkInterfaceTable;
  /** Binds one address; throws when it can't. */
  bind(hostname: string, port: number): ListenerHandle;
  logger: ListenerLogger;
  /** Runs `callback` every `intervalMs`; returns a cancel. Defaults to an unref'd interval. */
  schedule?(callback: () => void, intervalMs: number): () => void;
  intervalMs?: number;
}

export interface AutoListeners {
  /** Binds 127.0.0.1, throwing when it can't, then every other address it can. Returns the port. */
  start(): number;
  /** Re-reads the interfaces: binds new addresses and stops listeners whose address went away. */
  reconcile(): void;
  /** Where the daemon listens now, loopback first. */
  addresses(): NetworkAddress[];
  stop(): Promise<void>;
}

const PRIMARY_ADDRESS = "127.0.0.1";
// Tailscale coming up after boot, or a new DHCP lease, is picked up within this long.
const DEFAULT_INTERVAL_MS = 5_000;

interface BoundListener {
  entry: NetworkAddress;
  handle: ListenerHandle;
}

function scheduleInterval(callback: () => void, intervalMs: number): () => void {
  const timer = setInterval(callback, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

function formatEndpoint(address: string, port: number): string {
  return net.isIPv6(address) ? `[${address}]:${port}` : `${address}:${port}`;
}

function errorKey(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string") return code;
  return getErrorMessage(error);
}

/**
 * One listener per address for `auto` listen mode. `Bun.serve` takes one hostname, so loopback,
 * each LAN address and Tailscale get their own server sharing the daemon's handlers. Interfaces
 * change while the daemon runs (Tailscale starts after boot, Wi-Fi moves), so the set re-reads
 * them on an interval instead of watching for routing events.
 */
export function createAutoListeners(options: AutoListenersOptions): AutoListeners {
  const { logger } = options;
  const bound = new Map<string, BoundListener>();
  // The last bind failure per address, so a retry that fails the same way logs nothing.
  const failures = new Map<string, string>();
  const stopping = new Set<Promise<void>>();
  let port = options.port;
  let cancelSchedule: (() => void) | null = null;
  let running = false;

  // Bun closes the listening socket synchronously; the promise covers closing its connections.
  function stopListener(listener: BoundListener): void {
    let result: Promise<void> | void;
    try {
      result = listener.handle.stop(true);
    } catch (error) {
      result = Promise.reject(error);
    }
    const stopped = Promise.resolve(result)
      .catch((error: unknown) => {
        logger.warn(
          { err: error, address: listener.entry.address },
          "Failed to stop a listener cleanly",
        );
      })
      .finally(() => stopping.delete(stopped));
    stopping.add(stopped);
  }

  function readWanted(): NetworkAddress[] | null {
    try {
      return selectAutoListenAddresses(listNetworkAddresses(options.readInterfaces()));
    } catch (error) {
      logger.warn({ err: error }, "Could not read network interfaces; keeping current listeners");
      return null;
    }
  }

  function tryBind(entry: NetworkAddress): void {
    const endpoint = formatEndpoint(entry.address, port);
    try {
      const handle = options.bind(entry.address, port);
      bound.set(entry.address, { entry, handle });
      failures.delete(entry.address);
      logger.info(
        { address: entry.address, port, kind: entry.kind, interface: entry.interface },
        `Listening on http://${endpoint}`,
      );
    } catch (error) {
      const key = errorKey(error);
      if (failures.get(entry.address) === key) return;
      failures.set(entry.address, key);
      logger.warn(
        { err: error, address: entry.address, port, kind: entry.kind, interface: entry.interface },
        `Could not listen on ${endpoint}; retrying while the address exists`,
      );
    }
  }

  function reconcile(): void {
    if (!running) return;
    const wanted = readWanted();
    if (!wanted) return;
    const wantedByAddress = new Map(wanted.map((entry) => [entry.address, entry]));
    for (const [address, listener] of bound) {
      if (address === PRIMARY_ADDRESS) continue;
      const entry = wantedByAddress.get(address);
      if (entry) {
        listener.entry = entry;
        continue;
      }
      bound.delete(address);
      logger.info(
        { address, port, kind: listener.entry.kind, interface: listener.entry.interface },
        `Stopped listening on http://${formatEndpoint(address, port)}: the address went away`,
      );
      stopListener(listener);
    }
    for (const address of failures.keys()) {
      if (!wantedByAddress.has(address)) failures.delete(address);
    }
    for (const entry of wanted) {
      if (entry.address === PRIMARY_ADDRESS) {
        const primary = bound.get(PRIMARY_ADDRESS);
        if (primary) primary.entry = entry;
        continue;
      }
      if (!bound.has(entry.address)) tryBind(entry);
    }
  }

  return {
    start() {
      const handle = options.bind(PRIMARY_ADDRESS, port);
      port = handle.port ?? port;
      bound.set(PRIMARY_ADDRESS, {
        entry: { address: PRIMARY_ADDRESS, interface: null, kind: "loopback" },
        handle,
      });
      running = true;
      reconcile();
      cancelSchedule = (options.schedule ?? scheduleInterval)(
        reconcile,
        options.intervalMs ?? DEFAULT_INTERVAL_MS,
      );
      return port;
    },
    reconcile,
    addresses() {
      return [...bound.values()].map((listener) => listener.entry);
    },
    async stop() {
      running = false;
      cancelSchedule?.();
      cancelSchedule = null;
      for (const listener of bound.values()) stopListener(listener);
      bound.clear();
      failures.clear();
      await Promise.all(stopping);
    },
  };
}
