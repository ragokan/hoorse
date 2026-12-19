import { describe, expect, it, mock } from "bun:test";
import { DaemonConnectionError } from "@hoorse/client/internal/daemon-client";

// A daemon on a loaded host takes seconds to answer. The fake connects and answers after DELAY_MS, and
// times out, as the real client does, when the probe's budget is shorter.
const DELAY_MS = 2_000;
const answers = async (timeout: number) => {
  if (timeout < DELAY_MS) {
    await Bun.sleep(timeout);
    throw new DaemonConnectionError("Request timed out", "DAEMON_REQUEST_TIMEOUT");
  }
  await Bun.sleep(DELAY_MS);
};
const client = await import("../../utils/client.js");
await mock.module("../../utils/client.js", () => ({
  ...client,
  connectToDaemon: async ({ timeout }: { timeout: number }) => {
    await answers(timeout);
    return {
      isConnected: true,
      getLastServerInfoMessage: () => ({ serverId: "fake", version: "1.0.0" }),
      getDaemonStatus: async ({ timeout: budget }: { timeout: number }) => {
        await answers(budget);
        return {
          version: "1.0.0",
          pid: 1,
          nodePath: "node",
          passwordRequired: false,
          addresses: [],
        };
      },
      close: async () => {},
    };
  },
}));
const { probeDaemonStatus, renderStatusHuman } = await import("./status.js");

describe("daemon status, human output", () => {
  it("lists each address on its own line", () => {
    expect(
      renderStatusHuman({
        localDaemon: "running",
        listen: "127.0.0.1:3737",
        configuredListen: "auto:3737",
        note: undefined,
        addresses: [
          { address: "127.0.0.1", port: 3737, kind: "loopback", interface: "lo" },
          { address: "::1", port: 3737, kind: "loopback", interface: "lo" },
          { address: "10.0.0.4", port: 3737, kind: "lan", interface: "en0" },
          { address: "100.64.0.10", port: 3737, kind: "tailscale", interface: "utun4" },
          { address: "192.168.9.9", port: 3737, kind: "lan", interface: null },
        ],
      }),
    ).toBe(
      [
        "localDaemon: running",
        "listen: 127.0.0.1:3737",
        "configuredListen: auto:3737",
        "addresses:",
        "  localhost  127.0.0.1:3737",
        "  localhost  [::1]:3737",
        "  LAN        10.0.0.4:3737 (en0)",
        "  Tailscale  100.64.0.10:3737 (utun4)",
        "  LAN        192.168.9.9:3737",
      ].join("\n"),
    );
  });

  it("says when nothing is reachable", () => {
    expect(renderStatusHuman({ addresses: [] })).toBe("addresses: none");
  });

  it("names other addresses, such as a VM bridge behind 0.0.0.0", () => {
    expect(
      renderStatusHuman({
        addresses: [{ address: "192.168.64.1", port: 3737, kind: "other", interface: "bridge100" }],
      }),
    ).toBe(["addresses:", "  other      192.168.64.1:3737 (bridge100)"].join("\n"));
  });
});

describe("daemon status, probe", () => {
  it("reads a daemon that answers in 2 s as reachable, not unreachable", async () => {
    const result = await probeDaemonStatus(
      { home: "/tmp/hoorse-status-probe-test" },
      null,
      {},
      { name: "hoorse", channel: "stable" },
    );
    expect(result).toMatchObject({ connectedDaemon: "reachable", daemonVersion: "1.0.0" });
  }, 30_000);
});
