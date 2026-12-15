import { describe, expect, it } from "bun:test";
import type { NetworkInterfaceInfo } from "node:os";
import {
  listNetworkAddresses,
  reachableAddresses,
  selectAutoListenAddresses,
  type NetworkInterfaceTable,
} from "./network-addresses.js";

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

function v6(address: string, internal = false): NetworkInterfaceInfo {
  return {
    address,
    netmask: "ffff:ffff:ffff:ffff::",
    family: "IPv6",
    mac: "00:00:00:00:00:00",
    internal,
    cidr: `${address}/64`,
    scopeid: 0,
  };
}

// A Mac on Ethernet with Tailscale, VMware Fusion and VirtualBox host-only networks.
const wired: NetworkInterfaceTable = {
  lo0: [v4("127.0.0.1", true), v6("::1", true), v6("fe80::1", true)],
  en0: [v4("10.0.0.4"), v6("fe80::7eed:8dff:feaa:bffc")],
  vmnet1: [v4("172.16.12.1")],
  vmnet8: [v4("172.16.128.1")],
  vboxnet0: [v4("192.168.56.1")],
  utun3: [v4("100.64.0.10"), v6("fd7a:115c:a1e0::3238:e073"), v6("fe80::9edc:7811:7676:d38")],
  llw0: [v6("fe80::f047:1eff:feae:9ef6")],
};

// A Mac on Wi-Fi with Tailscale, Internet Sharing, a VM bridge and a corporate VPN.
const mac: NetworkInterfaceTable = {
  lo0: [v4("127.0.0.1", true), v6("::1", true), v6("fe80::1", true)],
  en0: [v4("192.168.0.20"), v6("fe80::1c2b:3a4d:5e6f:7081"), v6("2001:db8::5")],
  utun4: [v4("100.64.0.1"), v6("fd7a:115c:a1e0::ab12:101")],
  utun5: [v4("10.8.0.2")],
  bridge100: [v4("192.168.64.1")],
  vmenet0: [v4("192.168.65.1")],
  awdl0: [v6("fe80::a8bb:ccff:fedd:eeff")],
  anpi0: [v6("fe80::1234:5678:9abc:def0")],
};

function described(table: NetworkInterfaceTable) {
  return listNetworkAddresses(table).map(
    (entry) => `${entry.kind} ${entry.address} ${entry.interface}`,
  );
}

describe("network address classification", () => {
  it("keeps VMware and VirtualBox host-only networks out of the LAN", () => {
    expect(described(wired)).toEqual([
      "loopback 127.0.0.1 lo0",
      "loopback ::1 lo0",
      "lan 10.0.0.4 en0",
      "other 172.16.12.1 vmnet1",
      "other 172.16.128.1 vmnet8",
      "other 192.168.56.1 vboxnet0",
      "tailscale 100.64.0.10 utun3",
      "tailscale fd7a:115c:a1e0::3238:e073 utun3",
    ]);
  });

  it("finds Tailscale on a macOS utun by its range and keeps other tunnels and bridges out", () => {
    expect(described(mac)).toEqual([
      "loopback 127.0.0.1 lo0",
      "loopback ::1 lo0",
      "lan 192.168.0.20 en0",
      "other 2001:db8::5 en0",
      "tailscale 100.64.0.1 utun4",
      "tailscale fd7a:115c:a1e0::ab12:101 utun4",
      "other 10.8.0.2 utun5",
      "other 192.168.64.1 bridge100",
      "other 192.168.65.1 vmenet0",
    ]);
  });

  it("treats public and link-local IPv4 as other", () => {
    expect(
      described({
        en0: [v4("203.0.113.7")],
        en1: [v4("169.254.10.2")],
        en2: [v4("172.32.0.5")],
        en3: [v4("172.31.255.1")],
        en4: [v4("100.128.0.1")],
      }),
    ).toEqual([
      "other 203.0.113.7 en0",
      "other 169.254.10.2 en1",
      "other 172.32.0.5 en2",
      "lan 172.31.255.1 en3",
      "other 100.128.0.1 en4",
    ]);
  });
});

describe("auto listen selection", () => {
  it("binds loopback, the LAN address and Tailscale", () => {
    expect(selectAutoListenAddresses(listNetworkAddresses(wired))).toEqual([
      { address: "127.0.0.1", interface: "lo0", kind: "loopback" },
      { address: "::1", interface: "lo0", kind: "loopback" },
      { address: "10.0.0.4", interface: "en0", kind: "lan" },
      { address: "100.64.0.10", interface: "utun3", kind: "tailscale" },
      { address: "fd7a:115c:a1e0::3238:e073", interface: "utun3", kind: "tailscale" },
    ]);
  });

  it("binds no public IPv6 and no other loopback address", () => {
    const selected = selectAutoListenAddresses(
      listNetworkAddresses({ ...mac, lo0: [v4("127.0.0.1", true), v4("127.0.0.2", true)] }),
    ).map((entry) => entry.address);
    expect(selected).toEqual([
      "127.0.0.1",
      "192.168.0.20",
      "100.64.0.1",
      "fd7a:115c:a1e0::ab12:101",
    ]);
  });

  it("lists an address held by two interfaces once", () => {
    const selected = selectAutoListenAddresses(
      listNetworkAddresses({ en0: [v4("192.168.0.20")], en1: [v4("192.168.0.20")] }),
    );
    expect(selected).toEqual([{ address: "192.168.0.20", interface: "en0", kind: "lan" }]);
  });
});

describe("reachable addresses for an explicit listen host", () => {
  const addresses = listNetworkAddresses(wired);

  it("reaches every IPv4 address through 0.0.0.0, VM networks included", () => {
    expect(reachableAddresses("0.0.0.0", addresses).map((entry) => entry.address)).toEqual([
      "127.0.0.1",
      "10.0.0.4",
      "172.16.12.1",
      "172.16.128.1",
      "192.168.56.1",
      "100.64.0.10",
    ]);
  });

  it("reaches every address through ::", () => {
    expect(reachableAddresses("::", addresses)).toEqual(addresses);
  });

  it("reaches only the named address", () => {
    expect(reachableAddresses("100.64.0.10", addresses)).toEqual([
      { address: "100.64.0.10", interface: "utun3", kind: "tailscale" },
    ]);
    expect(reachableAddresses("localhost", addresses)).toEqual([
      { address: "localhost", interface: null, kind: "loopback" },
    ]);
    expect(reachableAddresses("192.168.9.9", addresses)).toEqual([
      { address: "192.168.9.9", interface: null, kind: "lan" },
    ]);
  });
});
