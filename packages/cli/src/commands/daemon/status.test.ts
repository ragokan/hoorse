import { describe, expect, it } from "bun:test";
import { renderStatusHuman } from "./status.js";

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
