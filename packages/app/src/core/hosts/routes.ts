// Backup addresses per saved host (Settings → Saved hosts → host → Addresses): an address model
// over core's HostEntry, whose `url` stays the primary's dial URL. A host's routes are its primary,
// then its backups; every connect starts the primary at once and each backup a moment later, and
// the first route that opens carries the session. A backup is end-to-end encrypted to the daemon
// key a trusted session pinned, or an address on the tailnet or this device.
//
// Core saves TCP routes only: a `directSocket` route is the desktop app's local socket, and core
// reaches the local daemon through discovery instead.
import {
  createEncryptedTransportFactory,
  decodeDaemonPublicKey,
  E2EE_HANDSHAKE_FAILED,
  E2EE_RECORD_REJECTED,
  E2EE_WS_PATH,
  type E2eePrimitives,
} from "../client/e2ee";
import type { DaemonClientConfig } from "../client/daemon-client";
import type { DaemonTransportFactory, WebSocketFactory } from "../client/daemon-client-transport-types";
import {
  createWebSocketTransportFactory,
  defaultWebSocketFactory,
} from "../client/daemon-client-websocket-transport";
import type { DaemonRoute } from "../client/daemon-client";
import { E2eeUnavailableError, e2eePrimitivesOrError } from "./e2ee";
import {
  buildDaemonWebSocketUrl,
  DEFAULT_DAEMON_PORT,
  normalizeHostPort,
  normalizeLoopbackToLocalhost,
} from "@hoorse/protocol/daemon-endpoints";

export { E2EE_HANDSHAKE_FAILED, E2EE_RECORD_REJECTED, E2EE_WS_PATH };

/** One TCP address of a host. */
export interface DirectTcpRoute {
  /** `direct:<endpoint>`, or `e2ee:<endpoint>` for an encrypted route. */
  id: string;
  type: "directTcp";
  /** `host:port`. */
  endpoint: string;
  useTls?: boolean;
  /**
   * The daemon's public key, pinned when the route was added. A route with one is end-to-end
   * encrypted: the client reaches `/ws/e2ee` and authenticates the daemon before it sends hello.
   */
  e2eePublicKey?: string;
  /**
   * Where an encrypted route's WebSocket is (default `E2EE_WS_PATH`): a host whose daemon serves its
   * encrypted socket elsewhere names it. Only an encrypted route has one; Hoorse's routes never do.
   */
  path?: string;
}

/** A host connection route, cut to what core saves. */
export type HostRoute = DirectTcpRoute;

/** A host's routes in dial order: the primary, then its backups. */
export type HostRoutes = [HostRoute, ...DirectTcpRoute[]];

/** Private request headers by route id, such as a Cloudflare Access service token. */
export type RouteHeaders = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** The part of a saved host the route model reads and writes. */
export interface RoutedHost {
  routes: HostRoutes;
  routeHeaders?: RouteHeaders;
}

export function primaryRoute(host: Pick<RoutedHost, "routes">): HostRoute {
  return host.routes[0];
}

function backupRoutes(host: Pick<RoutedHost, "routes">): DirectTcpRoute[] {
  const [, ...backups] = host.routes;
  return backups;
}

/** A route that authenticates the daemon's pinned key before it sends hello. */
export function isEncryptedRoute(
  connection: HostRoute | undefined,
): connection is DirectTcpRoute & { e2eePublicKey: string } {
  return connection?.type === "directTcp" && typeof connection.e2eePublicKey === "string";
}

/**
 * A daemon public key as `server_info` reports it: 32 bytes in canonical base64url without
 * padding, so the last character carries four bits and two zero bits.
 */
const E2EE_PUBLIC_KEY_PATTERN = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

function isDaemonPublicKeyText(value: string): boolean {
  return E2EE_PUBLIC_KEY_PATTERN.test(value);
}

/**
 * The daemon's public key as its `server_info` carries it (the daemon sends it exactly when its
 * key loaded). Read on a session over a route that can vouch for it (`pinningRouteIssue`), it is
 * the key a new or re-added address pins.
 */
export function readE2eeRouteSupport(serverInfo: unknown): string | null {
  if (!serverInfo || typeof serverInfo !== "object") return null;
  const key: unknown = Reflect.get(serverInfo, "e2eePublicKey");
  return typeof key === "string" && isDaemonPublicKeyText(key) ? key : null;
}

function directTcpConnectionId(endpoint: string, e2eePublicKey: string | undefined): string {
  return e2eePublicKey ? `e2ee:${endpoint}` : `direct:${endpoint}`;
}

/** A path a route may dial: absolute, with no query, fragment or dot segments. */
export function isRoutePath(value: unknown): value is string {
  return typeof value === "string" && /^\/[A-Za-z0-9._~/-]*$/.test(value) && !value.includes("..") && !value.includes("//");
}

/** An end-to-end encrypted route to the daemon whose key is `e2eePublicKey` (at `path` when its socket is not at `E2EE_WS_PATH`). */
export function createEncryptedRoute(input: { endpoint: string; useTls: boolean; e2eePublicKey: string; path?: string }): DirectTcpRoute {
  const endpoint = normalizeLoopbackToLocalhost(normalizeHostPort(input.endpoint));
  if (!isDaemonPublicKeyText(input.e2eePublicKey)) throw new Error("Invalid daemon key");
  return {
    id: directTcpConnectionId(endpoint, input.e2eePublicKey),
    type: "directTcp",
    endpoint,
    useTls: input.useTls,
    e2eePublicKey: input.e2eePublicKey,
    ...(isRoutePath(input.path) && input.path !== E2EE_WS_PATH ? { path: input.path } : {}),
  };
}

/**
 * Why `connection` can't be a backup, or null when it can. A backup is end-to-end encrypted to
 * the daemon's pinned key, so the password crosses only after the handshake, with or without TLS
 * (an access token is another matter: `routeHeadersIssue`); or it is an address on the tailnet or
 * this device, trusted as a primary there is.
 */
export function backupRouteIssue(connection: HostRoute): string | null {
  if (connection.type !== "directTcp") return "A backup must be a TCP address.";
  const trustedPath = isTailscaleConnection(connection) || isLoopbackConnection(connection);
  if (trustedPath || isEncryptedRoute(connection)) return null;
  return "Only a Tailscale address can follow it unencrypted.";
}

/**
 * Why `connection` can't carry request headers, such as a Cloudflare Access token, or null when it
 * can. Headers travel in the upgrade request, before the handshake, so only TLS keeps them from the
 * network: an encrypted `ws://` address on a LAN would hand the token to anyone listening there.
 */
export function routeHeadersIssue(connection: HostRoute): string | null {
  return usesTls(connection) ? null : "An access token needs a wss:// address.";
}

/**
 * Why a session over `connection` can't vouch for the daemon key a new backup pins, or null when
 * it can. The key is read from that session's `server_info`, so the route itself must be one no
 * one in between can answer for: the tailnet, this device, TLS or an already pinned key. A plain
 * LAN address can't.
 */
export function pinningRouteIssue(connection: HostRoute): string | null {
  if (connection.type !== "directTcp") return null;
  const trusted =
    connection.useTls === true ||
    isEncryptedRoute(connection) ||
    isTailscaleConnection(connection) ||
    isLoopbackConnection(connection);
  return trusted
    ? null
    : "Connect through a Tailscale, TLS or local address to add a backup: a plain LAN address can't vouch for the host's key.";
}

/** How Settings names a route: its address as the user would type it. */
export function formatRouteAddress(connection: HostRoute): string {
  if (!isEncryptedRoute(connection)) return connection.endpoint;
  const scheme = connection.useTls ? "wss" : "ws";
  const defaultPort = connection.useTls ? ":443" : ":80";
  const endpoint = connection.endpoint.endsWith(defaultPort)
    ? connection.endpoint.slice(0, -defaultPort.length)
    : connection.endpoint;
  return `${scheme}://${endpoint}`;
}

/** A short name for what kind of route this is, without its address. */
export function formatRouteKind(connection: HostRoute): string {
  const lan = isLanConnection(connection);
  if (isEncryptedRoute(connection)) return lan ? "LAN · End-to-end encrypted" : "End-to-end encrypted";
  if (isTailscaleConnection(connection)) return "Tailscale";
  if (isLoopbackConnection(connection)) return "This device";
  return lan ? "LAN" : "TCP";
}

/** Routes with every route after the first a valid backup, else null. */
function toHostRoutes(routes: readonly HostRoute[]): HostRoutes | null {
  const [primary, ...rest] = routes;
  if (!primary) return null;
  const backups: DirectTcpRoute[] = [];
  for (const route of rest) {
    if (route.type !== "directTcp" || backupRouteIssue(route)) return null;
    backups.push(route);
  }
  return [primary, ...backups];
}

export function hostConnectionEquals(left: HostRoute, right: HostRoute): boolean {
  return (
    left.type === right.type &&
    left.id === right.id &&
    left.endpoint === right.endpoint &&
    (left.useTls ?? false) === (right.useTls ?? false) &&
    left.e2eePublicKey === right.e2eePublicKey &&
    left.path === right.path
  );
}

export function routesEqual(left: readonly HostRoute[], right: readonly HostRoute[]): boolean {
  return left.length === right.length && left.every((route, index) => hostConnectionEquals(route, right[index]!));
}

function headersEqual(left: RouteHeaders | undefined, right: RouteHeaders | undefined): boolean {
  return JSON.stringify(left ?? {}) === JSON.stringify(right ?? {});
}

/** Whether a change to the host changes how the app reaches it: its routes or their secrets. */
export function hostReachChanged(
  previous: RoutedHost & { password?: string },
  next: RoutedHost & { password?: string },
): boolean {
  return (
    previous.password !== next.password ||
    !routesEqual(previous.routes, next.routes) ||
    !headersEqual(previous.routeHeaders, next.routeHeaders)
  );
}

function headersFor(routeHeaders: RouteHeaders | undefined, routes: readonly HostRoute[]): RouteHeaders | undefined {
  if (!routeHeaders) return undefined;
  // A route without TLS never carries headers, so a stored token on one is dropped, not kept.
  const kept = Object.fromEntries(
    routes.flatMap((route) =>
      routeHeaders[route.id] && !routeHeadersIssue(route) ? [[route.id, routeHeaders[route.id]!]] : [],
    ),
  );
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** `host` with its routes and their headers replaced, dropping headers of routes it no longer has. */
function withRoutes<T extends RoutedHost>(host: T, routes: HostRoutes, routeHeaders = host.routeHeaders): T {
  const { routeHeaders: _previous, ...rest } = host;
  const headers = headersFor(routeHeaders, routes);
  return { ...rest, routes, ...(headers ? { routeHeaders: headers } : {}) } as T;
}

/**
 * `host` with `route` as a backup. A backup already at that address is replaced where it stands,
 * with its headers; a new one goes after the backups of its kind (`backupRank`). An encrypted
 * primary at that address is re-pinned in place: adding it again is how a changed key on the first
 * address is fixed. Its id holds no key, so its password stays.
 */
export function withBackupRoute<T extends RoutedHost>(
  host: T,
  route: DirectTcpRoute,
  headers?: Readonly<Record<string, string>>,
): T {
  const issue = backupRouteIssue(route) ?? (headers && Object.keys(headers).length > 0 ? routeHeadersIssue(route) : null);
  if (issue) throw new Error(issue);
  const stored = storedConnection(route);
  const primary = primaryRoute(host);
  const repinsPrimary = primary.endpoint === stored.endpoint && isEncryptedRoute(primary);
  if (primary.endpoint === stored.endpoint && !repinsPrimary) {
    throw new Error("This is already the host's primary address.");
  }
  const backups = backupRoutes(host);
  const kept = backups.filter((backup) => backup.endpoint !== stored.endpoint);
  const { [stored.id]: _replaced, ...otherHeaders } = host.routeHeaders ?? {};
  const routeHeaders = headers && Object.keys(headers).length > 0 ? { ...otherHeaders, [stored.id]: headers } : otherHeaders;
  const replaced = backups.some((backup) => backup.endpoint === stored.endpoint);
  const placed = replaced
    ? backups.map((backup) => (backup.endpoint === stored.endpoint ? stored : backup))
    : withNewBackup(backups, stored);
  const routes: HostRoutes = repinsPrimary ? [stored, ...kept] : [primary, ...placed];
  return withRoutes(host, routes, routeHeaders);
}

/**
 * Where a new backup goes: LAN addresses first, then Tailscale, then the rest. A LAN address that
 * gets no answer holds the next route back only `LAN_ROUTE_STAGGER_MS`, a tunnel a full second.
 */
function backupRank(route: HostRoute): number {
  if (isLanConnection(route)) return 0;
  if (isTailscaleConnection(route)) return 1;
  return 2;
}

/** `backups` with `route` after the ones of its rank. */
function withNewBackup(backups: readonly DirectTcpRoute[], route: DirectTcpRoute): DirectTcpRoute[] {
  const at = backups.findIndex((backup) => backupRank(backup) > backupRank(route));
  return at < 0 ? [...backups, route] : [...backups.slice(0, at), route, ...backups.slice(at)];
}

/** `host` without the backup `routeId`. The primary can't be removed this way. */
export function withoutBackupRoute<T extends RoutedHost>(host: T, routeId: string): T {
  return withRoutes(host, [primaryRoute(host), ...backupRoutes(host).filter((route) => route.id !== routeId)]);
}

/**
 * Why `routeId` can't move up, or null when it can. The route it passes becomes a backup, so it
 * has to be one a backup can be.
 */
export function moveRouteUpIssue(host: Pick<RoutedHost, "routes">, routeId: string): string | null {
  const index = host.routes.findIndex((route) => route.id === routeId);
  if (index <= 0) return "Already first.";
  return backupRouteIssue(host.routes[index - 1]!);
}

/** `host` with `routeId` one place earlier. Moving a route to the front makes it the primary. */
export function withRouteMovedUp<T extends RoutedHost>(host: T, routeId: string): T {
  const issue = moveRouteUpIssue(host, routeId);
  if (issue) throw new Error(issue);
  const index = host.routes.findIndex((route) => route.id === routeId);
  const order = [...host.routes];
  [order[index - 1], order[index]] = [order[index]!, order[index - 1]!];
  const routes = toHostRoutes(order);
  if (!routes) throw new Error("This order leaves a route that can't be a backup.");
  return withRoutes(host, routes);
}

/**
 * A route as the registry reads it back: `127.0.0.1:3737` is `localhost:3737`, and its id follows
 * its endpoint and key. Hosts save routes in this form, so an address written two ways is one route.
 */
export function storedConnection(connection: DirectTcpRoute): DirectTcpRoute {
  return normalizeStoredRoute(connection) ?? connection;
}

/** A saved route read back, or null for one this build can't use (registry loader). */
export function normalizeStoredRoute(value: unknown): DirectTcpRoute | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (raw.type !== "directTcp" || typeof raw.endpoint !== "string") return null;
  if (raw.useTls !== undefined && typeof raw.useTls !== "boolean") return null;
  try {
    const endpoint = normalizeLoopbackToLocalhost(normalizeHostPort(raw.endpoint));
    if (!isUsableEndpoint(endpoint)) return null;
    const key = raw.e2eePublicKey;
    if (key !== undefined && (typeof key !== "string" || !isDaemonPublicKeyText(key))) return null;
    return {
      id: directTcpConnectionId(endpoint, key as string | undefined),
      type: "directTcp",
      endpoint,
      useTls: raw.useTls === true,
      ...(key ? { e2eePublicKey: key as string } : {}),
      ...(key && isRoutePath(raw.path) && raw.path !== E2EE_WS_PATH ? { path: raw.path } : {}),
    };
  } catch {
    return null;
  }
}

/** Saved route headers read back: `{ [routeId]: { [name]: value } }`, or undefined. */
export function normalizeStoredRouteHeaders(value: unknown): RouteHeaders | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, Record<string, string>> = {};
  for (const [id, headers] of Object.entries(value as Record<string, unknown>)) {
    if (!headers || typeof headers !== "object" || Array.isArray(headers)) continue;
    const entries = Object.entries(headers as Record<string, unknown>).filter(
      (entry): entry is [string, string] => entry[0].length > 0 && typeof entry[1] === "string",
    );
    if (entries.length) out[id] = Object.fromEntries(entries);
  }
  return Object.keys(out).length ? out : undefined;
}

function usesTls(connection: HostRoute): boolean {
  return connection.type === "directTcp" && connection.useTls === true;
}

/** `bad host:17473` passes host/port normalization but names no host a client can reach. */
function isUsableEndpoint(endpoint: string): boolean {
  try {
    return new URL(`http://${endpoint}`).hostname.length > 0;
  } catch {
    return false;
  }
}

/** A TCP address on a tailnet: 100.64.0.0/10, fd7a:115c:a1e0::/48 or a MagicDNS name. */
export function isTailscaleConnection(connection: HostRoute): boolean {
  if (connection.type !== "directTcp" || !isUsableEndpoint(connection.endpoint)) return false;
  const hostname = new URL(`http://${connection.endpoint}`).hostname.toLowerCase();
  const octets = /^100\.(\d+)\.\d+\.\d+$/.exec(hostname);
  if (octets) return Number(octets[1]) >= 64 && Number(octets[1]) <= 127;
  return hostname.startsWith("[fd7a:115c:a1e0:") || hostname.endsWith(".ts.net");
}

/**
 * A TCP address on a local network: a private or link-local IP (10/8, 172.16/12, 192.168/16,
 * 169.254/16, fc00::/7, fe80::/10) or a `.local` name. Tailscale's 100.64/10 is not one.
 */
export function isLanConnection(connection: HostRoute): boolean {
  if (connection.type !== "directTcp" || !isUsableEndpoint(connection.endpoint)) return false;
  const hostname = new URL(`http://${connection.endpoint}`).hostname.toLowerCase();
  if (hostname.endsWith(".local")) return true;
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(hostname);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return /^\[(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(hostname);
}

/** A TCP address on this device. */
export function isLoopbackConnection(connection: HostRoute): boolean {
  if (connection.type !== "directTcp" || !isUsableEndpoint(connection.endpoint)) return false;
  const hostname = new URL(`http://${connection.endpoint}`).hostname.toLowerCase();
  return hostname === "localhost" || hostname === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(hostname);
}

// ---------------------------------------------------------------------------------------------
// Core's entries: `url` is the primary's dial URL.

/**
 * The route a host's `url` dials: `ws://box.local:3737/ws` is `direct:box.local:3737`. A URL
 * without a port reads as its scheme's default. `e2eePublicKey` marks an encrypted primary (a
 * backup moved to the front).
 */
export function routeOfUrl(url: string, e2eePublicKey?: string, path?: string): DirectTcpRoute {
  const parsed = new URL(url);
  const useTls = parsed.protocol === "wss:" || parsed.protocol === "https:";
  const port = parsed.port || (useTls ? "443" : "80");
  const endpoint = normalizeLoopbackToLocalhost(normalizeHostPort(`${parsed.hostname}:${port}`));
  const key = e2eePublicKey && isDaemonPublicKeyText(e2eePublicKey) ? e2eePublicKey : undefined;
  return {
    id: directTcpConnectionId(endpoint, key),
    type: "directTcp",
    endpoint,
    useTls,
    ...(key ? { e2eePublicKey: key } : {}),
    ...(key && isRoutePath(path) && path !== E2EE_WS_PATH ? { path } : {}),
  };
}

/** The plain `ws(s)://endpoint/ws` URL of a route (encrypted routes dial `E2EE_WS_PATH` instead). */
export function routeUrl(route: HostRoute): string {
  return buildDaemonWebSocketUrl(route.endpoint, { useTls: route.useTls ?? false });
}

/** What core saves on a remote entry for its routes beside `url`. */
export interface EntryRoutes {
  url: string;
  /** The pinned key of an encrypted primary. */
  e2eePublicKey?: string;
  /** Where an encrypted primary's socket is, when not `E2EE_WS_PATH`. */
  e2eePath?: string;
  /** The routes after the primary, in dial order. */
  backups?: DirectTcpRoute[];
  routeHeaders?: RouteHeaders;
}

/** A saved host's routes: its `url`, then its backups. */
export function entryRoutes(entry: EntryRoutes): RoutedHost {
  const primary = routeOfUrl(entry.url, entry.e2eePublicKey, entry.e2eePath);
  const routes: HostRoutes = [primary, ...(entry.backups ?? [])];
  const headers = headersFor(entry.routeHeaders, routes);
  return { routes, ...(headers ? { routeHeaders: headers } : {}) };
}

/**
 * `entry` with `host`'s routes: `url` moves to a new primary (an unchanged primary keeps its URL,
 * path included), and the backups and headers are replaced.
 */
export function withEntryRoutes<T extends EntryRoutes>(entry: T, host: RoutedHost): T {
  const { e2eePublicKey: _key, e2eePath: _path, backups: _backups, routeHeaders: _headers, ...rest } = entry;
  const [primary, ...backups] = host.routes;
  const current = routeOfUrl(entry.url);
  const samePrimary = current.endpoint === primary.endpoint && (current.useTls ?? false) === (primary.useTls ?? false);
  const headers = headersFor(host.routeHeaders, host.routes);
  return {
    ...rest,
    url: samePrimary ? entry.url : routeUrl(primary),
    ...(primary.e2eePublicKey ? { e2eePublicKey: primary.e2eePublicKey } : {}),
    ...(primary.e2eePublicKey && primary.path ? { e2eePath: primary.path } : {}),
    ...(backups.length ? { backups } : {}),
    ...(headers ? { routeHeaders: headers } : {}),
  } as T;
}

// ---------------------------------------------------------------------------------------------
// Dialing.

/**
 * The opaque id a client knows a route by. Route evidence carries it, so it names the route's
 * place, never its address.
 */
export function routeIdAt(index: number): string {
  return index === 0 ? "primary" : `backup-${index}`;
}

/** The place in the host's routes a route id names, or null for an id this app didn't give. */
export function routeIndexOf(routeId: string | null): number | null {
  if (routeId === "primary") return 0;
  const backup = routeId ? /^backup-([1-9]\d*)$/.exec(routeId) : null;
  return backup ? Number(backup[1]) : null;
}

/**
 * A LAN address starts this long after the route before it, and the next route this long after the
 * LAN address, unless the earlier one fails sooner. At home the address opens in tens of
 * milliseconds, so a stalled Tailscale in front of it costs this much rather than a second; elsewhere
 * it usually gets no answer at all, so the 1 s default would be lost on every open away from home.
 */
export const LAN_ROUTE_STAGGER_MS = 300;

/** Whether a client for `host` needs routes rather than the one-URL config. */
export function needsRoutes(host: Pick<RoutedHost, "routes">): boolean {
  return host.routes.length > 1 || isEncryptedRoute(host.routes[0]);
}

export interface HostRoutePlatform {
  webSocketFactory?: WebSocketFactory;
  /**
   * Whether `webSocketFactory` sends request headers. NSH's global WebSocket can't (as a
   * browser's can't), so a route that needs them is left out; the phones'
   * `appRoutePlatform()` (hosts/websocket.ts) can on the native hosts, through the `websocket` module.
   */
  canSendHeaders?: boolean;
  encrypt?: typeof createEncryptedTransportFactory;
  /** The encrypted routes' X25519 and ChaCha20-Poly1305 (default: hosts/e2ee.ts `platformE2eePrimitives()`, the native module). */
  e2eePrimitives?: E2eePrimitives;
  /** The primary's dial URL when it isn't `routeUrl(primary)` (a saved URL with its own path). */
  primaryUrl?: string;
}

export interface HostRoutePlan {
  routes: DaemonRoute[];
  /** The saved route behind each route id. */
  connections: ReadonlyMap<string, HostRoute>;
  /** Set when an encrypted route was left out because this device's encryption is unavailable. */
  unavailable: E2eeUnavailableError | null;
  transportFactoryForRoute: (route: DaemonRoute) => DaemonTransportFactory;
}

/**
 * The routes this device can dial, in the host's order. A route whose transport isn't available
 * here (request headers, an unreadable key, an encrypted route while this device's encryption is
 * unavailable) is left out; its place keeps its id. Routes that aren't encrypted never depend on
 * this device's encryption.
 */
export function planHostRoutes(host: RoutedHost, platform: HostRoutePlatform = {}): HostRoutePlan {
  const socket = createWebSocketTransportFactory(platform.webSocketFactory ?? defaultWebSocketFactory);
  const encrypt = platform.encrypt ?? createEncryptedTransportFactory;
  const routes: DaemonRoute[] = [];
  const connections = new Map<string, HostRoute>();
  const factories = new Map<string, DaemonTransportFactory>();
  let unavailable: E2eeUnavailableError | null = null;
  host.routes.forEach((connection, index) => {
    const id = routeIdAt(index);
    // Headers ride the upgrade request in the clear without TLS, so a plain route never sends them.
    const headers = routeHeadersIssue(connection) ? undefined : host.routeHeaders?.[connection.id];
    if (headers && !platform.canSendHeaders) return;
    const url = index === 0 && platform.primaryUrl ? platform.primaryUrl : routeUrl(connection);
    const planned = planRoute(connection, url, platform, socket, encrypt);
    if (planned instanceof E2eeUnavailableError) {
      unavailable ??= planned;
      return;
    }
    if (!planned) return;
    routes.push({
      id,
      url: planned.url,
      ...(headers ? { headers: { ...headers } } : {}),
      ...(isLanConnection(connection) ? { staggerMs: LAN_ROUTE_STAGGER_MS } : {}),
    });
    connections.set(id, connection);
    factories.set(id, planned.factory);
  });
  // A LAN address also starts soon after the route before it: away from home it costs nothing, and
  // at home it carries the session in milliseconds whatever stalls in front of it.
  routes.forEach((route, index) => {
    const next = routes[index + 1];
    const nextConnection = next ? connections.get(next.id) : undefined;
    if (nextConnection && isLanConnection(nextConnection)) route.staggerMs = LAN_ROUTE_STAGGER_MS;
  });
  return {
    routes,
    connections,
    unavailable,
    // Fail closed: a plain socket for a route meant to be encrypted would send hello in the clear.
    transportFactoryForRoute: (route) => {
      const factory = factories.get(route.id);
      if (!factory) throw new Error("No transport for this route");
      return factory;
    },
  };
}

/**
 * A client's route options for `host`. A probe's client can become the host's live client, so
 * the probe asks for the return to the primary too.
 */
export function routedClientOptions(
  host: RoutedHost,
  platform: HostRoutePlatform = {},
): Required<Pick<DaemonClientConfig, "routes" | "transportFactoryForRoute" | "returnToPrimary">> {
  const plan = planHostRoutes(host, platform);
  // Say why when it is the device's own encryption, so the host shows that and not just Offline.
  if (plan.routes.length === 0) throw plan.unavailable ?? new Error("This device can't use any of the host's addresses.");
  return {
    routes: plan.routes,
    transportFactoryForRoute: plan.transportFactoryForRoute,
    returnToPrimary: plan.routes.length > 1,
  };
}

function planRoute(
  connection: HostRoute,
  url: string,
  platform: HostRoutePlatform,
  socket: DaemonTransportFactory,
  encrypt: typeof createEncryptedTransportFactory,
): { url: string; factory: DaemonTransportFactory } | E2eeUnavailableError | null {
  if (!isEncryptedRoute(connection)) return { url, factory: socket };
  let key: Uint8Array;
  try {
    key = decodeDaemonPublicKey(connection.e2eePublicKey);
  } catch {
    return null;
  }
  const encrypted = new URL(url);
  encrypted.pathname = connection.path ?? E2EE_WS_PATH;
  const primitives = platform.e2eePrimitives ?? e2eePrimitivesOrError();
  // Without usable native crypto (the web build) the route is left out, with the reason.
  if (primitives instanceof E2eeUnavailableError) return primitives;
  return { url: encrypted.toString(), factory: encrypt(socket, key, { primitives }) };
}

// ---------------------------------------------------------------------------------------------
// Typed backup addresses.

/** A backup address that can't be saved, with the reason to show beside the form. */
export class BackupRouteError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "BackupRouteError";
  }
}

/** The backup answered as another daemon. */
export class BackupRouteMismatchError extends BackupRouteError {
  constructor(serverId: string) {
    super(`This address reached another daemon (${serverId}).`);
    this.name = "BackupRouteMismatchError";
  }
}

/** A typed address without a scheme that names a LAN host: an IP literal or a `.local` name. */
const LOCAL_ADDRESS_PATTERN = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\]|[a-z0-9-]+(\.[a-z0-9-]+)*\.local)(:\d+)?\/?$/i;

/** The scheme to put before a typed address that has none: ws:// for a LAN host, else wss://. */
function schemePrefix(typed: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(typed)) return "";
  return LOCAL_ADDRESS_PATTERN.test(typed) ? "ws://" : "wss://";
}

/**
 * The address a backup dials, from what was typed: `wss://name`, `https://name` or a bare name
 * (TLS assumed, port 443) for a tunnel; `ws://`, a bare IP address or a `.local` name (no TLS, the
 * daemon's port 3737 unless typed) for an address on the LAN, the tailnet or this device. A path,
 * if any, is the encrypted route's own.
 */
export function parseBackupAddress(input: string): { endpoint: string; useTls: boolean } {
  const trimmed = input.trim();
  if (!trimmed) throw new BackupRouteError("Enter the backup's address.");
  const withScheme = `${schemePrefix(trimmed)}${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new BackupRouteError("Enter an address such as wss://hoorse.example.com.");
  }
  const scheme = url.protocol.toLowerCase();
  const useTls = scheme === "wss:" || scheme === "https:";
  if (!useTls && scheme !== "ws:" && scheme !== "http:") {
    throw new BackupRouteError("Use a wss:// or ws:// address.");
  }
  if (!url.hostname) throw new BackupRouteError("Enter the backup's host name.");
  if (url.username || url.password) {
    throw new BackupRouteError("Leave the user name and password out of the address.");
  }
  if (url.search || url.hash) throw new BackupRouteError("Leave the query out of the address.");
  if (url.pathname !== "/" && url.pathname !== E2EE_WS_PATH && url.pathname !== `${E2EE_WS_PATH}/`) {
    throw new BackupRouteError(`Use the address without a path, or with ${E2EE_WS_PATH}.`);
  }
  const port = url.port || (useTls ? "443" : String(DEFAULT_DAEMON_PORT));
  return { endpoint: `${url.hostname}:${port}`, useTls };
}

/**
 * What is wrong with a typed backup address, or null. Every backup is encrypted to the daemon's
 * key, so a `ws://` address on the LAN is fine; an access token is not (`backupTokenIssue`).
 */
export function backupAddressIssue(input: string): string | null {
  try {
    parseBackupAddress(input);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "Enter a valid address.";
  }
}

/**
 * Why a typed address can't carry an access token, or null when it can or doesn't parse (the
 * address field reports that). The token travels before the handshake, so it needs TLS.
 */
export function backupTokenIssue(input: string): string | null {
  try {
    return parseBackupAddress(input).useTls ? null : "An access token needs a wss:// address.";
  } catch {
    return null;
  }
}

/** Cloudflare Access service-token headers, which Access checks before it forwards a request. */
export const ACCESS_CLIENT_ID_HEADER = "CF-Access-Client-Id";
export const ACCESS_CLIENT_SECRET_HEADER = "CF-Access-Client-Secret";

/** `backupRouteFor`: the encrypted route a typed address pins, with its headers. */
export function backupRouteFor(
  host: RoutedHost,
  address: string,
  publicKey: string,
  typedHeaders: Readonly<Record<string, string>> | undefined,
): { route: DirectTcpRoute; headers: Readonly<Record<string, string>> | null } {
  const { endpoint, useTls } = parseBackupAddress(address);
  const route = createEncryptedRoute({ endpoint, useTls, e2eePublicKey: publicKey });
  const typed = typedHeaders && Object.keys(typedHeaders).length > 0 ? typedHeaders : null;
  const issue = backupRouteIssue(route) ?? (typed ? routeHeadersIssue(route) : null);
  if (issue) throw new BackupRouteError(issue);
  const kept = routeHeadersIssue(route) ? null : (host.routeHeaders?.[route.id] ?? null);
  return { route, headers: typed ?? kept };
}

/**
 * Why checking a backup address failed, in words the user can act on. `failureCode` is the probe's
 * fixed code (`HostProbeError.failureCode`); close text on a backup comes from whatever holds its TLS
 * session, so only fixed codes are read.
 */
export function describeBackupRouteFailure(error: unknown): string {
  if (error instanceof BackupRouteError || error instanceof E2eeUnavailableError) return error.message;
  const details = (error && typeof error === "object" ? error : {}) as {
    authFailureReason?: unknown;
    failureCode?: unknown;
    message?: unknown;
  };
  if (details.authFailureReason) return "The daemon refused this device's saved password through this address.";
  const code = typeof details.failureCode === "string" ? details.failureCode : null;
  if (code === E2EE_HANDSHAKE_FAILED || code === E2EE_RECORD_REJECTED) {
    return "This address didn't prove it reaches this host's daemon. Check that it leads to this host.";
  }
  const message = error instanceof Error ? error.message : String(error);
  if (code === "connect_timeout" || /timed out/i.test(message)) return "This address didn't answer in time.";
  return `Couldn't connect through this address: ${message}`;
}

// ---------------------------------------------------------------------------------------------
// Key faults.

/**
 * What Settings shows on a route whose pinned key is in doubt, by route id.
 *
 * - `key_changed`: over a session the app trusts to vouch for the key (`pinningRouteIssue`), the
 *   daemon reported a key other than the one this route pinned. The user adds the address again to
 *   pin the new key. This is the only source of "key changed".
 * - `unverified`: the route's handshake failed with `e2ee_handshake_failed`. Anything on the
 *   route's path (its TLS peer, or the LAN for a `ws://` route) can send that, so it is a neutral
 *   note, never a reason to re-pin.
 *
 * A route that later wins, a later try at it that ends another way, or a trusted session that
 * confirms its pin clears it, and so does any change to the host's routes (route ids are places in
 * the list). Only a trusted session clears `key_changed` short of the route winning.
 */
export type RouteKeyFault = "key_changed" | "unverified";

export type RouteKeyFaults = ReadonlyMap<string, RouteKeyFault>;

/** One attempt's route evidence (`DaemonClientAttempt`'s `routes`) applied to `previous`. */
export function noteRouteAttempt(previous: RouteKeyFaults, routes: unknown): RouteKeyFaults {
  if (!Array.isArray(routes)) return previous;
  const next = new Map(previous);
  for (const route of routes) {
    if (!route || typeof route !== "object") continue;
    const routeId: unknown = Reflect.get(route, "routeId");
    if (typeof routeId !== "string") continue;
    const failure: unknown = Reflect.get(route, "failure");
    const outcome: unknown = Reflect.get(route, "outcome");
    const openMs: unknown = Reflect.get(route, "openMs");
    if (outcome === "won") next.delete(routeId);
    else if (failure === E2EE_HANDSHAKE_FAILED) {
      if (next.get(routeId) !== "key_changed") next.set(routeId, "unverified");
    } else if (
      next.get(routeId) === "unverified" &&
      (typeof failure === "string" || (outcome === "superseded" && typeof openMs === "number"))
    ) {
      // A later try at this route ended some other way: the note was about an attempt now past.
      next.delete(routeId);
    }
  }
  return sameFaults(previous, next) ? previous : next;
}

/**
 * Compares each encrypted route's pin with the key the daemon reports over a session that can vouch
 * for it (`pinningRouteIssue`): Tailscale, this device, TLS or another encrypted route. Called
 * on every such connect, whichever route won, so a changed key shows while the route can still be
 * fixed. The route that carried the session matches by construction when it is encrypted.
 */
export function confirmRouteKeys(
  previous: RouteKeyFaults,
  routes: readonly HostRoute[],
  trustedServerInfo: unknown,
): RouteKeyFaults {
  const current = readE2eeRouteSupport(trustedServerInfo);
  if (current === null) return previous;
  const next = new Map(previous);
  routes.forEach((route, index) => {
    if (!isEncryptedRoute(route)) return;
    if (route.e2eePublicKey === current) next.delete(routeIdAt(index));
    else next.set(routeIdAt(index), "key_changed");
  });
  return sameFaults(previous, next) ? previous : next;
}

function sameFaults(a: RouteKeyFaults, b: RouteKeyFaults): boolean {
  return a.size === b.size && [...b].every(([id, fault]) => a.get(id) === fault);
}