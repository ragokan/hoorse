import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import net from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { DaemonClient, type WebSocketLike } from "@hoorse/client/internal/daemon-client";
import { hashDaemonPassword } from "../auth.js";
import { parseListenString } from "@hoorse/protocol/listen-address";
import {
  listNetworkAddresses,
  reachableAddresses,
  selectAutoListenAddresses,
  type NetworkInterfaceTable,
  type NetworkAddress,
} from "../listen/network-addresses.js";
import { createTestHoorseDaemon, type TestHoorseDaemon } from "../test-utils/hoorse-daemon.js";
import { waitFor } from "../../../../../test-utils/bun.js";

// A real daemon with `auto` listen mode binds this machine's real interfaces in a temp home. The
// password keeps the test daemon closed to the LAN and the tailnet while it runs.
const PASSWORD = `auto-listen-${randomBytes(8).toString("hex")}`;
const PASSWORD_HASH = hashDaemonPassword(PASSWORD);

function endpoint(address: string, port: number): string {
  return net.isIPv6(address) ? `[${address}]:${port}` : `${address}:${port}`;
}

function client(address: string, port: number): DaemonClient {
  return new DaemonClient({
    url: `ws://${endpoint(address, port)}/ws`,
    clientId: `clid_auto_listen_${randomBytes(4).toString("hex")}`,
    password: PASSWORD,
    webSocketFactory: (url) => new WebSocket(url) as unknown as WebSocketLike,
    reconnect: { enabled: false },
    connectTimeoutMs: 5_000,
  });
}

function tcpConnect(address: string, port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: address, port });
    socket.setTimeout(2_000, () => {
      socket.destroy();
      resolve("ETIMEDOUT");
    });
    socket.once("connect", () => {
      socket.destroy();
      resolve("connected");
    });
    socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
  });
}

// Some macOS Tailscale routes cannot reach this host's own IPv6 address. Check the
// transport independently of Bun.serve/HTTP before requiring traffic over that route.
// Include loopback on the same port: Tailscale can proxy IPv4 self-connections there.
async function rawTcpSelfRoute(address: string): Promise<string> {
  const servers: net.Server[] = [];
  const sockets = new Set<net.Socket>();
  let port = 0;
  try {
    for (const host of new Set(["127.0.0.1", "::1", address])) {
      const server = net.createServer((socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
        socket.end("hoorse-self-route");
      });
      servers.push(server);
      server.listen(port, host);
      await once(server, "listening");
      port = (server.address() as net.AddressInfo).port;
    }
    return await new Promise<string>((resolve) => {
      const socket = net.connect({ host: address, port });
      sockets.add(socket);
      let body = "";
      socket.on("data", (chunk) => {
        body += chunk.toString();
      });
      socket.once("end", () =>
        resolve(body === "hoorse-self-route" ? "connected" : "unexpected payload"),
      );
      socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
      socket.setTimeout(2_000, () => {
        socket.destroy();
        resolve("ETIMEDOUT");
      });
    });
  } finally {
    for (const socket of sockets) socket.destroy();
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve, reject) => {
            if (!server.listening) return resolve();
            server.close((error) => (error ? reject(error) : resolve()));
          }),
      ),
    );
  }
}

function withPort(entries: NetworkAddress[], port: number) {
  return entries.map((entry) => ({ ...entry, port }));
}

const machine = listNetworkAddresses(networkInterfaces());
const selected = selectAutoListenAddresses(machine);
const expected = [
  selected.find((entry) => entry.address === "127.0.0.1") ?? {
    address: "127.0.0.1",
    interface: null,
    kind: "loopback",
  },
  ...selected.filter((entry) => entry.address !== "127.0.0.1"),
];
const selfRoutes = new Map<string, string>();
for (const entry of expected.filter((candidate) => candidate.kind === "tailscale"))
  selfRoutes.set(entry.address, await rawTcpSelfRoute(entry.address));
describe("auto listen mode on this machine's interfaces", () => {
  const unbound = machine.filter(
    (entry) =>
      net.isIPv4(entry.address) && !expected.some((bound) => bound.address === entry.address),
  );
  let daemon: TestHoorseDaemon;

  beforeAll(async () => {
    // Empty hostnames is the default allowlist (localhost and IP literals), so the Host check runs.
    daemon = await createTestHoorseDaemon({
      listen: "auto",
      hostnames: [],
      auth: { password: PASSWORD_HASH },
    });
    const loopback = client("127.0.0.1", daemon.port);
    await loopback.connect();
    await loopback.close();
  }, 30_000);

  afterAll(async () => {
    await daemon?.close();
  });

  test("parses auto:<port> and reports loopback as the bound target", () => {
    expect(parseListenString("auto:3737")).toEqual({ type: "auto", port: 3737 });
    expect(daemon.daemon.getListenTarget()).toEqual({
      type: "tcp",
      host: "127.0.0.1",
      port: daemon.port,
    });
  });

  test("status lists loopback, LAN and Tailscale, and nothing else", async () => {
    const loopback = client("127.0.0.1", daemon.port);
    await loopback.connect();
    try {
      const status = await loopback.getDaemonStatus();
      expect(status.listen).toBe(`127.0.0.1:${daemon.port}`);
      expect(status.addresses).toEqual(withPort(expected, daemon.port));
      expect(status.addresses?.map((entry) => entry.kind)).not.toContain("other");
    } finally {
      await loopback.close();
    }
  });

  for (const entry of expected) {
    const route = selfRoutes.get(entry.address) ?? "connected";
    test.skipIf(route !== "connected")(
      `listener ${entry.address} serves HTTP and WebSocket${route === "connected" ? "" : ` (raw TCP self-route: ${route})`}`,
      async () => {
        const served: string[] = [];
        const base = `http://${endpoint(entry.address, daemon.port)}`;
        const health = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5_000) });
        const status = await fetch(`${base}/api/status`, {
          headers: { Authorization: `Bearer ${PASSWORD}` },
          signal: AbortSignal.timeout(5_000),
        });
        const rebound = await fetch(`${base}/api/health`, {
          headers: { Host: `evil.example:${daemon.port}` },
          signal: AbortSignal.timeout(5_000),
        });

        const remote = client(entry.address, daemon.port);
        let serverId: string | undefined;
        try {
          await remote.connect();
          serverId = remote.getLastServerInfoMessage()?.serverId;
        } finally {
          await remote.close();
        }

        served.push(
          [
            entry.address,
            health.status,
            status.status,
            rebound.status,
            serverId === daemon.daemon.getServerId() ? "hello" : "no-hello",
          ].join(" "),
        );
        expect(served).toEqual([`${entry.address} 200 200 403 hello`]);
      },
      60_000,
    );
  }

  test("VM bridges and other excluded addresses have no listener", async () => {
    const results = await Promise.all(
      unbound.map(async (entry) => [entry.address, await tcpConnect(entry.address, daemon.port)]),
    );
    // Darwin rejects some VM bridge self-routes before it can reach a listener.
    // A VPN tunnel can swallow SYNs to its own address (ETIMEDOUT), so accept it alongside refusals.
    // The status test above checks the listener set for those addresses too.
    for (const [, result] of results) {
      expect(result).not.toBe("connected");
      expect(result).toMatch(/^(ECONNREFUSED|EADDRNOTAVAIL|ETIMEDOUT)$/);
    }
  });
});

// Interfaces change while a daemon runs: Tailscale comes up after boot, Wi-Fi moves. The daemon
// reads a table the test edits and re-reads it when the test says, so an address can appear and
// vanish on cue. ::1 stands in for the new address because every test machine can bind it.
describe("auto listen mode follows addresses that come and go", () => {
  const IPV4_LOOPBACK: NetworkInterfaceInfo = {
    address: "127.0.0.1",
    netmask: "255.0.0.0",
    family: "IPv4",
    mac: "00:00:00:00:00:00",
    internal: true,
    cidr: "127.0.0.1/8",
  };
  const IPV6_LOOPBACK: NetworkInterfaceInfo = {
    address: "::1",
    netmask: "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
    family: "IPv6",
    mac: "00:00:00:00:00:00",
    internal: true,
    cidr: "::1/128",
    scopeid: 0,
  };
  let table: NetworkInterfaceTable = { lo: [IPV4_LOOPBACK] };
  let rereadInterfaces: () => void = () => {
    throw new Error("the daemon never scheduled an interface re-read");
  };
  let daemon: TestHoorseDaemon;

  beforeAll(async () => {
    daemon = await createTestHoorseDaemon({
      listen: "auto",
      hostnames: [],
      auth: { password: PASSWORD_HASH },
      autoListen: {
        readInterfaces: () => table,
        schedule: (callback) => {
          rereadInterfaces = callback;
          return () => {};
        },
      },
    });
  }, 30_000);

  afterAll(async () => {
    await daemon?.close();
  });

  async function statusAddresses(): Promise<string[]> {
    const loopback = client("127.0.0.1", daemon.port);
    await loopback.connect();
    try {
      const status = await loopback.getDaemonStatus();
      return (status.addresses ?? []).map(
        (entry) => `${entry.kind} ${endpoint(entry.address, entry.port)}`,
      );
    } finally {
      await loopback.close();
    }
  }

  async function serverIdOver(address: string): Promise<string | undefined> {
    const remote = client(address, daemon.port);
    await remote.connect();
    try {
      await remote.getDaemonStatus();
      return remote.getLastServerInfoMessage()?.serverId;
    } finally {
      await remote.close();
    }
  }

  test("binds an address that appears after boot and drops it when it goes away", async () => {
    const port = daemon.port;
    expect(await statusAddresses()).toEqual([`loopback 127.0.0.1:${port}`]);
    expect(await tcpConnect("::1", port)).toBe("ECONNREFUSED");

    table = { lo: [IPV4_LOOPBACK, IPV6_LOOPBACK] };
    rereadInterfaces();

    expect(await statusAddresses()).toEqual([
      `loopback 127.0.0.1:${port}`,
      `loopback [::1]:${port}`,
    ]);
    expect((await fetch(`http://[::1]:${port}/api/health`)).status).toBe(200);
    expect(await serverIdOver("::1")).toBe(daemon.daemon.getServerId());

    table = { lo: [IPV4_LOOPBACK] };
    rereadInterfaces();

    expect(await statusAddresses()).toEqual([`loopback 127.0.0.1:${port}`]);
    expect(await tcpConnect("::1", port)).toBe("ECONNREFUSED");
  });

  test("the default timer re-reads interfaces without an injected schedule", async () => {
    let interfaces: NetworkInterfaceTable = { lo: [IPV4_LOOPBACK] };
    const automatic = await createTestHoorseDaemon({
      listen: "auto",
      auth: { password: PASSWORD_HASH },
      autoListen: { readInterfaces: () => interfaces },
    });
    try {
      expect(await tcpConnect("::1", automatic.port)).toBe("ECONNREFUSED");
      interfaces = { lo: [IPV4_LOOPBACK, IPV6_LOOPBACK] };
      await waitFor(async () => expect(await tcpConnect("::1", automatic.port)).toBe("connected"), {
        timeout: 7_000,
      });
      expect((await fetch(`http://[::1]:${automatic.port}/api/health`)).status).toBe(200);

      interfaces = { lo: [IPV4_LOOPBACK] };
      await waitFor(
        async () => expect(await tcpConnect("::1", automatic.port)).toBe("ECONNREFUSED"),
        { timeout: 7_000 },
      );
    } finally {
      await automatic.close();
    }
  }, 20_000);
});

describe("explicit listen hosts report where they are reachable", () => {
  test("0.0.0.0 lists every IPv4 address, container bridges included", async () => {
    const daemon = await createTestHoorseDaemon({
      listen: "0.0.0.0",
      auth: { password: PASSWORD_HASH },
    });
    const loopback = client("127.0.0.1", daemon.port);
    try {
      await loopback.connect();
      const status = await loopback.getDaemonStatus();
      expect(status.listen).toBe(`0.0.0.0:${daemon.port}`);
      expect(status.addresses).toEqual(
        withPort(
          reachableAddresses("0.0.0.0", listNetworkAddresses(networkInterfaces())),
          daemon.port,
        ),
      );
    } finally {
      await loopback.close();
      await daemon.close();
    }
  });
});
