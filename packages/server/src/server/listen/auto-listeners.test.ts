import { describe, expect, it } from "bun:test";
import type { NetworkInterfaceInfo } from "node:os";
import { createAutoListeners, type ListenerHandle } from "./auto-listeners.js";
import type { NetworkInterfaceTable } from "./network-addresses.js";

function v4(address: string, internal = false): NetworkInterfaceInfo {
  return {
    address,
    netmask: "255.255.255.0",
    family: "IPv4",
    mac: "00:00:00:00:00:00",
    internal,
    cidr: `${address}/24`,
  };
}

const loopback = { lo0: [v4("127.0.0.1", true)] };

class FakeNetwork {
  table: NetworkInterfaceTable = { ...loopback };
  readonly events: string[] = [];
  readonly logs: string[] = [];
  readonly refusing = new Map<string, string>();
  tableError: Error | null = null;
  private nextPort = 41000;
  private scheduled: (() => void) | null = null;

  readInterfaces = (): NetworkInterfaceTable => {
    if (this.tableError) throw this.tableError;
    return this.table;
  };

  bind = (hostname: string, port: number): ListenerHandle => {
    const code = this.refusing.get(hostname);
    if (code) throw Object.assign(new Error(`bind ${hostname} failed`), { code });
    const boundPort = port === 0 ? this.nextPort++ : port;
    this.events.push(`bind ${hostname}:${boundPort}`);
    return {
      port: boundPort,
      stop: async () => {
        this.events.push(`stop ${hostname}:${boundPort}`);
      },
    };
  };

  logger = {
    info: (_context: object, message: string) => this.logs.push(`info ${message}`),
    warn: (_context: object, message: string) => this.logs.push(`warn ${message}`),
  };

  schedule = (callback: () => void) => {
    this.scheduled = callback;
    return () => {
      this.scheduled = null;
    };
  };

  tick(): void {
    this.scheduled?.();
  }

  get isScheduled(): boolean {
    return this.scheduled !== null;
  }
}

function start(network: FakeNetwork, port = 0) {
  const listeners = createAutoListeners({
    port,
    readInterfaces: network.readInterfaces,
    bind: network.bind,
    logger: network.logger,
    schedule: network.schedule,
  });
  return { listeners, port: listeners.start() };
}

function bound(listeners: ReturnType<typeof createAutoListeners>): string[] {
  return listeners.addresses().map((entry) => `${entry.kind} ${entry.address}`);
}

describe("auto listeners", () => {
  it("binds loopback first and gives every other address its port", () => {
    const network = new FakeNetwork();
    network.table = {
      ...loopback,
      en0: [v4("10.0.0.4")],
      bridge100: [v4("192.168.64.1")],
      utun4: [v4("100.64.0.10")],
    };
    const { listeners, port } = start(network);
    expect(port).toBe(41000);
    expect(network.events).toEqual([
      "bind 127.0.0.1:41000",
      "bind 10.0.0.4:41000",
      "bind 100.64.0.10:41000",
    ]);
    expect(bound(listeners)).toEqual([
      "loopback 127.0.0.1",
      "lan 10.0.0.4",
      "tailscale 100.64.0.10",
    ]);
  });

  it("fails to start when loopback can't be bound", () => {
    const network = new FakeNetwork();
    network.refusing.set("127.0.0.1", "EADDRINUSE");
    expect(() => start(network, 47123)).toThrow("bind 127.0.0.1 failed");
    expect(network.events).toEqual([]);
    expect(network.isScheduled).toBe(false);
  });

  it("binds loopback even when the interface table doesn't list it", () => {
    const network = new FakeNetwork();
    network.table = { en0: [v4("192.168.0.20")] };
    const { listeners } = start(network, 47123);
    expect(bound(listeners)).toEqual(["loopback 127.0.0.1", "lan 192.168.0.20"]);
  });

  it("stops the listener of an address that goes away and binds its replacement", async () => {
    const network = new FakeNetwork();
    network.table = { ...loopback, en0: [v4("192.168.0.20")] };
    const { listeners } = start(network, 47123);
    network.table = { ...loopback, en0: [v4("192.168.0.31")] };
    network.tick();
    await listeners.stop();
    expect(network.events).toEqual([
      "bind 127.0.0.1:47123",
      "bind 192.168.0.20:47123",
      "stop 192.168.0.20:47123",
      "bind 192.168.0.31:47123",
      "stop 127.0.0.1:47123",
      "stop 192.168.0.31:47123",
    ]);
  });

  it("keeps serving and retries an address that refuses to bind, logging it once", () => {
    const network = new FakeNetwork();
    network.table = { ...loopback, utun4: [v4("100.64.0.10")] };
    network.refusing.set("100.64.0.10", "EADDRNOTAVAIL");
    const { listeners } = start(network, 47123);
    network.tick();
    network.tick();
    expect(bound(listeners)).toEqual(["loopback 127.0.0.1"]);
    expect(network.logs.filter((line) => line.startsWith("warn"))).toEqual([
      "warn Could not listen on 100.64.0.10:47123; retrying while the address exists",
    ]);

    network.refusing.delete("100.64.0.10");
    network.tick();
    expect(bound(listeners)).toEqual(["loopback 127.0.0.1", "tailscale 100.64.0.10"]);
  });

  it("keeps its listeners when the interface table can't be read", () => {
    const network = new FakeNetwork();
    network.table = { ...loopback, en0: [v4("10.0.0.4")] };
    const { listeners } = start(network, 47123);
    network.tableError = new Error("uv_interface_addresses failed");
    network.tick();
    expect(bound(listeners)).toEqual(["loopback 127.0.0.1", "lan 10.0.0.4"]);
    expect(network.events).toEqual(["bind 127.0.0.1:47123", "bind 10.0.0.4:47123"]);
  });

  it("stops every listener and the interface poll on stop", async () => {
    const network = new FakeNetwork();
    network.table = { ...loopback, en0: [v4("10.0.0.4")] };
    const { listeners } = start(network, 47123);
    await listeners.stop();
    network.table = { ...loopback, en0: [v4("10.0.0.4")], utun4: [v4("100.64.0.10")] };
    listeners.reconcile();
    expect(network.isScheduled).toBe(false);
    expect(network.events).toEqual([
      "bind 127.0.0.1:47123",
      "bind 10.0.0.4:47123",
      "stop 127.0.0.1:47123",
      "stop 10.0.0.4:47123",
    ]);
    expect(listeners.addresses()).toEqual([]);
  });
});
