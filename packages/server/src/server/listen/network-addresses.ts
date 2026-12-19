import net from "node:net";
import type { NetworkInterfaceInfo } from "node:os";

/** What `os.networkInterfaces()` returns. */
export type NetworkInterfaceTable = NodeJS.Dict<NetworkInterfaceInfo[]>;

/** `other` covers container and VM bridges, VPNs other than Tailscale, and public addresses. */
type NetworkAddressKind = "loopback" | "lan" | "tailscale" | "other";

export interface NetworkAddress {
  address: string;
  /** The interface the address sits on; null for a configured host the table doesn't list. */
  interface: string | null;
  kind: NetworkAddressKind;
}

// VM bridges and tunnels: Internet Sharing and Virtualization.framework (bridge*, vmenet*), VMware
// (vmnet*), VirtualBox (vboxnet*), WireGuard, ZeroTier and other VPNs (tun, tap, utun, wg, ipsec,
// ppp, zt), and Apple's own (gif, stf, anpi, awdl, llw). Tailscale also uses a utun, so it is
// matched by its range before this list.
const VIRTUAL_INTERFACE =
  /^(vmnet|vmenet|bridge|vboxnet|tun|tap|utun|wg|ipsec|ppp|zt|gif|stf|anpi|awdl|llw)/i;

function ipv4Subnets(...ranges: [string, number][]) {
  const list = new net.BlockList();
  for (const [base, prefix] of ranges) list.addSubnet(base, prefix, "ipv4");
  return list;
}

const LOOPBACK = ipv4Subnets(["127.0.0.0", 8]);
const TAILSCALE = ipv4Subnets(["100.64.0.0", 10]);
const PRIVATE = ipv4Subnets(["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16]);

function classify(address: string, interfaceName: string | null): NetworkAddressKind {
  if (address === "localhost") return "loopback";
  if (net.isIPv4(address)) {
    if (LOOPBACK.check(address, "ipv4")) return "loopback";
    // Tailscale hands out CGNAT addresses (100.64.0.0/10) on a utun.
    if (TAILSCALE.check(address, "ipv4")) return "tailscale";
    if (interfaceName && VIRTUAL_INTERFACE.test(interfaceName)) return "other";
    return PRIVATE.check(address, "ipv4") ? "lan" : "other";
  }
  const normalized = address.toLowerCase();
  if (normalized === "::1") return "loopback";
  // Tailscale's IPv6 ULA prefix, fd7a:115c:a1e0::/48.
  if (normalized.startsWith("fd7a:115c:a1e0:")) return "tailscale";
  return "other";
}

/** A peer's address as a socket reports it; an IPv4-mapped IPv6 address reads as its IPv4. */
export function classifyPeerAddress(address: string): NetworkAddressKind {
  const normalized = address.toLowerCase();
  return classify(
    normalized.startsWith("::ffff:") && net.isIPv4(normalized.slice(7))
      ? normalized.slice(7)
      : normalized,
    null,
  );
}

/**
 * Every address on the machine, classified. IPv6 link-local addresses are left out: a client
 * can't reach one without naming the interface.
 */
export function listNetworkAddresses(table: NetworkInterfaceTable): NetworkAddress[] {
  const addresses: NetworkAddress[] = [];
  for (const [name, entries] of Object.entries(table)) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv6" && entry.address.toLowerCase().startsWith("fe80:")) continue;
      addresses.push({
        address: entry.address,
        interface: name,
        kind: classify(entry.address, name),
      });
    }
  }
  return addresses;
}

/**
 * What `auto` listens on: 127.0.0.1 and ::1, private IPv4 on physical interfaces, and Tailscale's
 * IPv4 and IPv6 addresses. LAN IPv6 is left out: a global address is reachable from the internet
 * wherever the router doesn't filter it.
 */
export function selectAutoListenAddresses(addresses: NetworkAddress[]): NetworkAddress[] {
  const selected = new Map<string, NetworkAddress>();
  for (const entry of addresses) {
    if (!selected.has(entry.address) && isAutoListenAddress(entry)) {
      selected.set(entry.address, entry);
    }
  }
  return [...selected.values()];
}

function isAutoListenAddress(entry: NetworkAddress): boolean {
  switch (entry.kind) {
    case "loopback":
      return entry.address === "127.0.0.1" || entry.address === "::1";
    case "lan":
      return net.isIPv4(entry.address);
    case "tailscale":
      return true;
    case "other":
      break;
  }
  return false;
}

/** Where a daemon bound to one explicit host accepts connections. */
export function reachableAddresses(host: string, addresses: NetworkAddress[]): NetworkAddress[] {
  if (host === "0.0.0.0") return addresses.filter((entry) => net.isIPv4(entry.address));
  if (host === "::") return addresses;
  const listed = addresses.find((entry) => entry.address === host);
  return [listed ?? { address: host, interface: null, kind: classify(host, null) }];
}
