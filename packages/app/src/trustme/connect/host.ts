// The built-in host: the Trustme server described by the build, as core's registry keeps a host (hosts/registry.ts
// `BuiltInHost`), and the redeem addresses on the same server.
import { createEncryptedRoute, isRoutePath, type HostRoutes } from "../../core/hosts/routes";
import type { BuiltInHost } from "../../core/hosts/registry";
import type { TrustmeServer } from "./types";

export const TRUSTME_HOST_ID = "trustme";
export const TRUSTME_HOST_LABEL = "Trustme";
/** The daemon's encrypted device socket (the only path the tunnel lets a device reach without an Access sign-in). */
export const DEVICE_WS_PATH = "/trustme/device/ws";
export const DEVICE_REDEEM_PATH = "/trustme/device/redeem";

if (!isRoutePath(DEVICE_WS_PATH) || !isRoutePath(DEVICE_REDEEM_PATH)) throw new Error("The device paths must be plain absolute paths.");

/** The build's server when it names one the app can dial, else null. */
export function usableServer(server: TrustmeServer): TrustmeServer | null {
  return server.serverId && server.e2eePublicKey && server.routes.length > 0 ? server : null;
}

/** The host a signed-in device connects to: every address end-to-end encrypted to the pinned key, at the device socket. */
export function builtInHostOf(server: TrustmeServer): BuiltInHost | null {
  if (!usableServer(server)) return null;
  try {
    const routes = server.routes.map((route) =>
      createEncryptedRoute({ endpoint: route.endpoint, useTls: route.useTls, e2eePublicKey: server.e2eePublicKey, path: DEVICE_WS_PATH }),
    );
    const [primary, ...backups] = routes;
    if (!primary) return null;
    return { id: TRUSTME_HOST_ID, label: TRUSTME_HOST_LABEL, serverId: server.serverId, routes: [primary, ...backups] satisfies HostRoutes };
  } catch {
    return null;
  }
}

/** The redeem endpoint on each of the server's addresses, in dial order. */
export function redeemUrls(server: TrustmeServer): string[] {
  return server.routes.map((route) => `${route.useTls ? "https" : "http"}://${route.endpoint}${DEVICE_REDEEM_PATH}`);
}
