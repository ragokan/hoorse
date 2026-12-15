// A saved host's addresses (routes) as Settings shows them, over core: `hostRoutes(entry)` reads the rows
// (the primary, then its backups, and their private headers), and the host's link carries what the session
// knows (`activeRouteIndex()`, `routeKeyFaults()`, `addBackupRoute`). The route rules, the backup address
// parsing and the failure copy are core's (hosts/routes.ts); the registry removes and reorders
// (`removeBackupRoute`, `moveRouteUp`). The Add backup address form's rules and submission live here too.
import {
  ACCESS_CLIENT_ID_HEADER,
  ACCESS_CLIENT_SECRET_HEADER,
  backupAddressIssue,
  BackupRouteError,
  backupTokenIssue,
  type HostEntry,
  hostRoutes,
  type HostRoute,
  type HostStore,
  type RouteHeaders,
  type RouteKeyFaults,
} from "../../core";

const NO_ROUTES: HostRoute[] = [];
const NO_HEADERS: RouteHeaders = {};
const NO_FAULTS: RouteKeyFaults = new Map();

/** The host's routes in dial order: the primary, then its backups (none before the local host is found). */
export function routesOf(host: HostStore): HostRoute[] {
  return hostRoutes(host.entry())?.routes ?? NO_ROUTES;
}

/** Private request headers by route id (a Cloudflare Access token). */
export function routeHeadersOf(host: HostStore): RouteHeaders {
  return hostRoutes(host.entry())?.routeHeaders ?? NO_HEADERS;
}

/** The route carrying the session while online (0 the primary), else null. */
export function activeRouteIndexOf(host: HostStore): number | null {
  return host.link.activeRouteIndex?.() ?? null;
}

/** Doubts about routes' pinned keys, by route id (`routeIdAt`). */
export function routeKeyFaultsOf(host: HostStore): RouteKeyFaults {
  return host.link.routeKeyFaults?.() ?? NO_FAULTS;
}


// ---- Add backup address -------------------------------------------------------------------------

export interface BackupRouteDraft {
  address: string;
  clientId: string;
  clientSecret: string;
}
export type BackupRouteField = keyof BackupRouteDraft;
type BackupRouteIssues = Partial<Record<BackupRouteField, string>>;

/** What is wrong with the draft. The access token is optional, but whole, and TLS-only. */
export function backupRouteIssues(draft: BackupRouteDraft): BackupRouteIssues {
  const issues: BackupRouteIssues = {};
  const address = backupAddressIssue(draft.address);
  if (address) issues.address = address;
  const clientId = draft.clientId.trim();
  const clientSecret = draft.clientSecret.trim();
  if (clientId && !clientSecret) issues.clientSecret = "Enter the client secret too.";
  if (clientSecret && !clientId) issues.clientId = "Enter the client ID too.";
  const token = clientId || clientSecret ? backupTokenIssue(draft.address) : null;
  if (token && !issues.clientId) issues.clientId = token;
  return issues;
}

export function backupRouteSubmission(draft: BackupRouteDraft): { address: string; headers?: Record<string, string> } {
  const clientId = draft.clientId.trim();
  const clientSecret = draft.clientSecret.trim();
  return {
    address: draft.address.trim(),
    ...(clientId && clientSecret ? { headers: { [ACCESS_CLIENT_ID_HEADER]: clientId, [ACCESS_CLIENT_SECRET_HEADER]: clientSecret } } : {}),
  };
}

/**
 * Adds the draft as a backup through the host's connection (`HostConnection.addBackupRoute`): it connects through
 * the address, checks it reaches this host's daemon, then saves it with its access token. Rejects with core's copy.
 */
export function addBackupRoute(host: HostStore, draft: BackupRouteDraft): Promise<HostEntry> {
  const link = host.link;
  if (!link.addBackupRoute) return Promise.reject(new BackupRouteError("Connect to the host first."));
  return link.addBackupRoute(backupRouteSubmission(draft));
}
