import { randomUUID } from "node:crypto";
import type { ClientSocketPath } from "../connected-clients/index.js";

export interface WebSocketConnectionIdentity {
  connectionId: string;
  openedAt: number;
  peer: "loopback" | "local_ipc" | "external";
  browserOrigin: boolean;
  host?: string;
  origin?: string;
  userAgent?: string;
  remoteAddress?: string;
  /** The socket came in on `/ws/e2ee` and carries the encrypted route channel. */
  encrypted?: boolean;
  clientId?: string;
  sessionId?: string;
  appVersion?: string;
}

export interface SocketRequestMetadata {
  host?: string;
  origin?: string;
  userAgent?: string;
  remoteAddress?: string;
  encrypted?: boolean;
  // A person the daemon's extension identified at the upgrade (an Access identity); admitted without the password.
  principalId?: string;
  // The upgrade is admitted by the extension's credentials alone (a Trustme device path): no daemon password.
  extensionOnly?: boolean;
  // Frees this socket's place among the unadmitted extension-only sockets; called once it is admitted or closed.
  releaseHandshake?: () => void;
}

export function createWebSocketConnectionIdentity(
  requestMetadata: SocketRequestMetadata,
): WebSocketConnectionIdentity {
  return {
    connectionId: `conn_${randomUUID().replaceAll("-", "")}`,
    openedAt: Date.now(),
    peer: resolveConnectionPeer(requestMetadata),
    browserOrigin: requestMetadata.origin !== undefined,
    ...(requestMetadata.host ? { host: requestMetadata.host } : {}),
    ...(requestMetadata.origin ? { origin: requestMetadata.origin } : {}),
    ...(requestMetadata.userAgent ? { userAgent: requestMetadata.userAgent } : {}),
    ...(requestMetadata.remoteAddress ? { remoteAddress: requestMetadata.remoteAddress } : {}),
    ...(requestMetadata.encrypted ? { encrypted: true } : {}),
  };
}

/**
 * What a check connection may send and stay off Devices: it reads `server_info` from hello. A
 * heartbeat is left out because with `session.read` it registers the socket for completion pushes.
 */
export const CHECK_REQUESTS: ReadonlySet<string> = new Set(["ping"]);

export function socketPath(identity: WebSocketConnectionIdentity): ClientSocketPath {
  return {
    peer: identity.peer,
    ...(identity.remoteAddress ? { remoteAddress: identity.remoteAddress } : {}),
    ...(identity.encrypted ? { encrypted: true } : {}),
  };
}

export function sessionConnectionKey(principalId: string, clientId: string): string {
  return JSON.stringify([principalId, clientId]);
}

export function toConnectionLogFields(
  identity: WebSocketConnectionIdentity,
): Record<string, string> {
  return {
    connectionId: identity.connectionId,
    ...(identity.encrypted ? { route: "e2ee" } : {}),
    peer: identity.peer,
    ...(identity.host ? { host: identity.host } : {}),
    ...(identity.origin ? { origin: identity.origin } : {}),
    ...(identity.userAgent ? { userAgent: identity.userAgent } : {}),
    ...(identity.remoteAddress ? { remoteAddress: identity.remoteAddress } : {}),
    ...(identity.clientId ? { clientId: identity.clientId } : {}),
    ...(identity.sessionId ? { sessionId: identity.sessionId } : {}),
    ...(identity.appVersion ? { appVersion: identity.appVersion } : {}),
  };
}

function resolveConnectionPeer(
  requestMetadata: SocketRequestMetadata,
): WebSocketConnectionIdentity["peer"] {
  if (!requestMetadata.remoteAddress) return "local_ipc";
  return isLoopbackAddress(requestMetadata.remoteAddress) ? "loopback" : "external";
}

function isLoopbackAddress(address: string): boolean {
  const normalized = address.toLowerCase();
  if (normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") return true;
  const ipv4 = normalized.startsWith("::ffff:") ? normalized.slice("::ffff:".length) : normalized;
  return ipv4.startsWith("127.");
}

function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

function defaultPortForOriginProtocol(protocol: string): string | null {
  if (protocol === "http:") {
    return "80";
  }
  if (protocol === "https:") {
    return "443";
  }
  return null;
}

const CANONICAL_LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0:0:0:0:0:0:0:1"]);

// Only the canonical loopback names are one origin. A *.localhost name or another 127.x address
// on the same port is a different site: on Linux another local server can listen on 127.0.0.2,
// and a browser page there must not reach the daemon as if it were its own.
function isLoopbackAlias(hostname: string): boolean {
  return CANONICAL_LOOPBACK_HOSTS.has(stripIpv6Brackets(hostname).toLowerCase());
}

export function isWebSocketSameOrigin(
  origin: string | undefined,
  requestHost: string | null,
): boolean {
  if (!origin || !requestHost) {
    return false;
  }

  if (origin === `http://${requestHost}` || origin === `https://${requestHost}`) {
    return true;
  }

  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  const originPort = originUrl.port || defaultPortForOriginProtocol(originUrl.protocol);
  if (!originPort) {
    return false;
  }

  // The Host is read the way the Origin is, under the Origin's scheme so its default port matches.
  let requestUrl: URL;
  try {
    requestUrl = new URL(`${originUrl.protocol}//${requestHost}`);
  } catch {
    return false;
  }
  const requestPort = requestUrl.port || defaultPortForOriginProtocol(originUrl.protocol);
  if (originPort !== requestPort) {
    return false;
  }

  return isLoopbackAlias(originUrl.hostname) && isLoopbackAlias(requestUrl.hostname);
}
