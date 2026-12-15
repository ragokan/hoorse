import type { DaemonStatus as ExtDaemonStatus } from "../../../core/ext";

type DaemonStatus = Pick<ExtDaemonStatus, "addresses">;
type ListenAddress = NonNullable<DaemonStatus["addresses"]>[number];

export interface ReachabilityRow {
  id: "localhost" | "lan" | "tailscale" | "other";
  label: string;
  value: string;
}

function formatAddress(entry: ListenAddress, withInterface: boolean): string {
  const endpoint = entry.address.includes(":")
    ? `[${entry.address}]:${entry.port}`
    : `${entry.address}:${entry.port}`;
  return withInterface && entry.interface ? `${endpoint} (${entry.interface})` : endpoint;
}

function addressesOfKind(
  addresses: ListenAddress[],
  kind: string,
  withInterface: boolean,
): string | null {
  const matching = addresses.filter((entry) => entry.kind === kind);
  if (matching.length === 0) return null;
  return matching.map((entry) => formatAddress(entry, withInterface)).join(", ");
}

/**
 * Rows for Settings → Local daemon: localhost, LAN and Tailscale. Interface names help
 * on the LAN (en0) and for other addresses (a VM bridge behind 0.0.0.0); loopback and
 * Tailscale interfaces tell the reader nothing.
 */
export function describeReachability(status: DaemonStatus): ReachabilityRow[] {
  const addresses = status.addresses ?? [];
  const other = addressesOfKind(addresses, "other", true);
  const rows: ReachabilityRow[] = [
    {
      id: "localhost",
      label: "Localhost",
      value: addressesOfKind(addresses, "loopback", false) ?? "Not listening",
    },
    { id: "lan", label: "LAN", value: addressesOfKind(addresses, "lan", true) ?? "Not listening" },
    {
      id: "tailscale",
      label: "Tailscale",
      value: addressesOfKind(addresses, "tailscale", false) ?? "Not listening",
    },
    ...(other ? [{ id: "other" as const, label: "Other", value: other }] : []),
  ];
  return rows;
}
