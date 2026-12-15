// The Devices page's rows: what each connected client is called, how it connects and what it may do.
// Data comes from `HostStore.devices` (stores/devices.ts).
import type { ConnectedClient } from "@hoorse/protocol/connected-clients";
import { OWNER_PERMISSIONS, type DaemonPermission } from "@hoorse/protocol/messages";

/** One word for what a client may do: its pill on the Devices page. */
export function summarizePermissions(permissions: readonly DaemonPermission[]): string {
  const granted = new Set(permissions);
  if (OWNER_PERMISSIONS.every((permission) => granted.has(permission))) return "Full access";
  if (granted.size > 0 && [...granted].every((permission) => permission.endsWith(".read")))
    return "Read only";
  return granted.size === 1 ? "1 permission" : `${granted.size} permissions`;
}

const ROUTE_LABELS: Record<ConnectedClient["route"], string> = {
  local: "Local",
  lan: "LAN",
  tailscale: "Tailscale",
  tunnel: "Tunnel",
  other: "Network",
};

/** How the client reaches the host. A tunnel's route is always the encrypted channel. */
export function describeClientRoute(client: Pick<ConnectedClient, "route" | "encrypted">): string {
  const route = ROUTE_LABELS[client.route];
  return client.encrypted && client.route !== "tunnel" ? `${route}, encrypted` : route;
}

function clientKind(client: Pick<ConnectedClient, "platform" | "clientType">): string {
  switch (client.platform) {
    case "ios":
      return "iOS";
    case "android":
      return "Android";
    case "desktop":
      return "Desktop";
    case "web":
      return "Web";
  }
  if (client.clientType === "cli") return "CLI";
  if (client.clientType === "mcp") return "MCP";
  return client.clientType === "browser" ? "Web" : "App";
}

/** The device and system: "iOS 26.1"; the desktop app reports its system's name itself. */
export function describeClientDevice(
  client: Pick<ConnectedClient, "platform" | "clientType" | "osVersion">,
): string {
  if (client.platform === "desktop" && client.osVersion) return client.osVersion;
  const kind = clientKind(client);
  return client.osVersion && client.platform !== "web" ? `${kind} ${client.osVersion}` : kind;
}

/** A row's title: the name the client gave itself, or its kind. The caller's row too. */
export function clientTitle(client: ConnectedClient): string {
  return client.name ?? clientKind(client);
}

/**
 * The Devices page's groups. The caller's own connection is told apart by the daemon's `current`
 * flag and gets its own card, so no name another client chooses can pass for it. Tools such as
 * `hoorse` commands fold into one row.
 */
export function groupClients(clients: readonly ConnectedClient[]): {
  thisDevice: ConnectedClient[];
  others: ConnectedClient[];
  tools: ConnectedClient[];
} {
  const isTool = (client: ConnectedClient) =>
    client.clientType === "cli" || client.clientType === "mcp";
  return {
    thisDevice: clients.filter((client) => client.current),
    others: clients.filter((client) => !client.current && !isTool(client)),
    tools: clients.filter((client) => !client.current && isTool(client)),
  };
}

/** The line under the title: how the client connects and its app version. */
export function clientHint(client: ConnectedClient): string {
  return [
    describeClientRoute(client),
    client.appVersion ? `v${client.appVersion.replace(/^v/, "")}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
