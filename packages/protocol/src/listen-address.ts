import { isIPv4, isIPv6 } from "./host-allowlist.js";

// `daemon.listen` and HOORSE_LISTEN as the daemon binds them. The daemon, its start check and the
// desktop's read them here, so "3737" and "LOCALHOST:3737" mean the same to all three.

export type ListenTarget =
  | { type: "tcp"; host: string; port: number }
  | { type: "auto"; port: number }
  | { type: "socket"; path: string };

export function parseListenString(listen: string): ListenTarget {
  const value = listen.trim();
  if (value.startsWith("unix://")) {
    return { type: "socket", path: value.slice(7) };
  }
  if (value.startsWith("/") || value.startsWith("~")) {
    return { type: "socket", path: value };
  }
  if (/^\d+$/.test(value)) {
    return { type: "tcp", host: "127.0.0.1", port: parseInt(value, 10) };
  }
  if (value.includes(":")) {
    const lastColonIdx = value.lastIndexOf(":");
    const host = value.slice(0, lastColonIdx);
    const parsedPort = parseInt(value.slice(lastColonIdx + 1), 10);
    if (!Number.isFinite(parsedPort)) {
      throw new Error(`Invalid port in listen string: ${listen}`);
    }
    if (host.trim() === "auto") return { type: "auto", port: parsedPort };
    const cleanHost = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    return { type: "tcp", host: cleanHost || "127.0.0.1", port: parsedPort };
  }
  throw new Error(`Invalid listen string: ${listen}`);
}

/** Why the daemon can't bind a listen address as written. */
export type ListenProblem = "non_ascii" | "invalid";

const DNS_NAME = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?$/i;

/**
 * Null when the daemon can bind the address: a unix socket, or `<port>`, `auto:<port>` or
 * `<host>:<port>` with a port up to 65535 and a host that is a DNS name (punycode for an
 * internationalised one), an IPv4 address or an IPv6 address, bracketed and with an optional zone.
 */
export function listenProblem(listen: string): ListenProblem | null {
  let target: ListenTarget;
  try {
    target = parseListenString(listen);
  } catch {
    return "invalid";
  }
  if (target.type === "socket") return target.path.trim() === "" ? "invalid" : null;
  if (!/(?:^|:)\d{1,5}$/.test(listen.trim()) || target.port > 65_535) return "invalid";
  if (target.type === "auto") return null;
  if (/\P{ASCII}/u.test(target.host)) return "non_ascii";
  return isIPv4(target.host) || isIPv6(target.host) || DNS_NAME.test(target.host)
    ? null
    : "invalid";
}

/** Whether only this machine can connect: a unix socket or a loopback host. `auto` adds the LAN. */
export function isLocalOnlyListen(target: ListenTarget): boolean {
  if (target.type === "socket") return true;
  if (target.type === "auto") return false;
  const host = target.host.toLowerCase();
  if (host === "localhost" || host === "::1") return true;
  return isIPv4(host) && host.startsWith("127.");
}

/** `127.0.0.1:3737`, `[::]:3737`, `auto:3737` or a socket's path. */
export function formatListenTarget(listenTarget: ListenTarget | null): string | null {
  if (!listenTarget) return null;
  if (listenTarget.type === "tcp") {
    const host = listenTarget.host;
    return `${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${listenTarget.port}`;
  }
  if (listenTarget.type === "auto") return `auto:${listenTarget.port}`;
  return listenTarget.path;
}
