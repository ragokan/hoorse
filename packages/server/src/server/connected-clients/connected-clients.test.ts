import { describe, expect, test } from "bun:test";
import { MAX_CONNECTED_CLIENTS } from "@hoorse/protocol/connected-clients";
import { describeClientRoute, listConnectedClients, type ConnectedClientRecord } from "./index.js";

function record(overrides: Partial<ConnectedClientRecord>): ConnectedClientRecord {
  return {
    id: "session",
    current: false,
    check: false,
    clientType: "mobile",
    clientInfo: null,
    appVersion: null,
    permissions: ["daemon.read"],
    connectedAt: 1,
    sockets: 1,
    path: { peer: "local_ipc" },
    ...overrides,
  };
}

describe("describeClientRoute", () => {
  test("names where the socket came from without carrying its address", () => {
    expect(describeClientRoute({ peer: "local_ipc" })).toEqual({
      route: "local",
      encrypted: false,
    });
    expect(describeClientRoute({ peer: "loopback", remoteAddress: "127.0.0.1" })).toEqual({
      route: "local",
      encrypted: false,
    });
    // cloudflared hands an encrypted route over from loopback.
    expect(
      describeClientRoute({ peer: "loopback", remoteAddress: "::1", encrypted: true }),
    ).toEqual({ route: "tunnel", encrypted: true });
    expect(describeClientRoute({ peer: "external", remoteAddress: "100.64.0.25" })).toEqual({
      route: "tailscale",
      encrypted: false,
    });
    expect(
      describeClientRoute({ peer: "external", remoteAddress: "fd7a:115c:a1e0::1234" }),
    ).toEqual({ route: "tailscale", encrypted: false });
    expect(
      describeClientRoute({
        peer: "external",
        remoteAddress: "::ffff:192.168.0.200",
        encrypted: true,
      }),
    ).toEqual({ route: "lan", encrypted: true });
    expect(describeClientRoute({ peer: "external", remoteAddress: "203.0.113.9" })).toEqual({
      route: "other",
      encrypted: false,
    });
    expect(describeClientRoute(null)).toEqual({ route: "local", encrypted: false });
  });
});

describe("listConnectedClients", () => {
  test("lists tools too, leaves checks out, and puts the caller, then live clients, first", () => {
    const clients = listConnectedClients([
      record({ id: "waiting", connectedAt: 1, sockets: 0 }),
      record({ id: "cli", clientType: "cli", connectedAt: 2 }),
      record({ id: "mcp", clientType: "mcp", connectedAt: 3 }),
      record({ id: "phone", connectedAt: 5 }),
      record({ id: "browser", clientType: "browser", connectedAt: 4 }),
      record({ id: "me", current: true, connectedAt: 6 }),
      // A backup-address check, live or held for its reconnect, is never a device.
      record({ id: "check", check: true, connectedAt: 7 }),
      record({ id: "closed-check", check: true, connectedAt: 0, sockets: 0 }),
    ]);
    expect(clients.map((client) => client.id)).toEqual([
      "me",
      "cli",
      "mcp",
      "browser",
      "phone",
      "waiting",
    ]);
  });

  test("never sends more than a reader accepts, keeping the caller and live clients", () => {
    const records = [
      ...Array.from({ length: MAX_CONNECTED_CLIENTS + 10 }, (_, index) =>
        record({ id: `held-${index}`, connectedAt: index, sockets: 0 }),
      ),
      record({ id: "live", connectedAt: 5_000 }),
      record({ id: "me", current: true, connectedAt: 6_000 }),
    ];
    const clients = listConnectedClients(records);
    expect(clients).toHaveLength(MAX_CONNECTED_CLIENTS);
    expect(clients.slice(0, 3).map((client) => client.id)).toEqual(["me", "live", "held-0"]);
  });

  test("shows each label as one plain line, without hidden or control characters", () => {
    const [client] = listConnectedClients([
      record({
        clientInfo: {
          // A bidi override, zero-width space, word joiner, BOM and line breaks.
          name: "This device\u202Eenohp\n\tX\u200B\u2060\uFEFF",
          platform: "\u0007ios",
          osVersion: "\u200E26.1\r\n",
        },
        appVersion: "0.8.16\u202E\u0000 beta",
      }),
    ]);
    expect(client).toMatchObject({
      name: "This deviceenohp X",
      platform: "ios",
      osVersion: "26.1",
      appVersion: "0.8.16 beta",
    });
    // A label of only hidden characters is no label.
    const [blank] = listConnectedClients([
      record({ clientInfo: { name: "\u202E\u200B" }, appVersion: "\n" }),
    ]);
    expect(blank).toMatchObject({ name: null, appVersion: null });
  });

  test("copies only the hello's labels, trimmed, and leaves blank ones null", () => {
    const [client] = listConnectedClients([
      record({
        clientInfo: { name: "  Phone  ", platform: "", osVersion: " 26.1 " },
        appVersion: " ",
        permissions: ["daemon.read", "session.read"],
      }),
    ]);
    expect(client).toEqual({
      id: "session",
      current: false,
      name: "Phone",
      platform: null,
      osVersion: "26.1",
      clientType: "mobile",
      appVersion: null,
      route: "local",
      encrypted: false,
      permissions: ["daemon.read", "session.read"],
      connectedAt: 1,
      sockets: 1,
    });
  });
});
