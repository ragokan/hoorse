import {
  isDefaultAllowedHostname,
  isIPv6,
  matchesHostnamePattern,
  normalizeHostname,
} from "@hoorse/protocol/host-allowlist";

export type HostnamesConfig = true | string[] | undefined;

const HOSTNAME = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;

/** One hostname, IP or bracketed IPv6 with an optional numeric port, or null for anything else. */
function parseStrictHostname(hostHeader: string): string | null {
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end === -1 || !/^(:\d{1,5})?$/.test(trimmed.slice(end + 1))) return null;
    const address = trimmed.slice(1, end);
    return isIPv6(address) ? address : null;
  }
  const match = /^([^:]+)(?::\d{1,5})?$/.exec(trimmed);
  if (!match) return null;
  const hostname = normalizeHostname(match[1]!);
  return HOSTNAME.test(hostname) ? hostname : null;
}

function parseHostnameFromHostHeader(hostHeader: string): string | null {
  const trimmed = hostHeader.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end === -1) return null;
    return normalizeHostname(trimmed.slice(1, end));
  }

  const colonIndex = trimmed.indexOf(":");
  if (colonIndex === -1) {
    return normalizeHostname(trimmed);
  }
  return normalizeHostname(trimmed.slice(0, colonIndex));
}

/**
 * Vite-style hostname allowlist check, adapted to raw Host headers.
 *
 * Semantics:
 * - `hostnames === true` => allow any host.
 * - `hostnames === []` or `undefined` => allow localhost, *.localhost, and all IPs.
 * - `hostnames === ['.example.com', 'myhost']` => allow those *in addition* to defaults.
 */
export function isHostnameAllowed(
  hostHeader: string | undefined,
  hostnames: HostnamesConfig,
): boolean {
  const hostname = hostHeader ? parseHostnameFromHostHeader(hostHeader) : null;
  if (!hostname) return false;

  if (hostnames === true) return true;

  if (isDefaultAllowedHostname(hostname)) return true;

  const patterns = hostnames ?? [];
  for (const pattern of patterns) {
    if (matchesHostnamePattern(hostname, pattern)) return true;
  }
  return false;
}

/**
 * Whether a request with this Host may only open the encrypted route: it names one of `patterns`
 * (same forms as `hostnames`, with no defaults), or patterns exist and the Host is not one plain
 * hostname. Failing closed there keeps every spelling of a listed name, such as a comma-joined
 * repeat, off the plain routes even when `hostnames` is `true`. A request with no Host, such as a
 * local Unix-socket client, is never encrypted-only; a tunnel always sends one.
 */
export function isEncryptedOnlyHost(
  hostHeader: string | undefined,
  patterns: readonly string[],
): boolean {
  if (patterns.length === 0 || !hostHeader?.trim()) return false;
  const hostname = parseStrictHostname(hostHeader);
  if (hostname === null) return true;
  return patterns.some((pattern) => matchesHostnamePattern(hostname, pattern));
}

/** Persisted `daemon.encryptedHostnames` plus comma-separated `HOORSE_ENCRYPTED_HOSTNAMES`. */
export function mergeEncryptedHostnames(
  persisted: readonly string[] | undefined,
  raw: string | undefined,
): string[] {
  const values = [...(persisted ?? []), ...(raw ?? "").split(",")];
  return Array.from(new Set(values.map((v) => v.trim()).filter((v) => v.length > 0)));
}

export function mergeHostnames(values: Array<HostnamesConfig>): HostnamesConfig {
  let merged: string[] = [];
  for (const value of values) {
    if (value === true) return true;
    if (!value) continue;
    merged = merged.concat(value);
  }

  const deduped = Array.from(new Set(merged.map((v) => v.trim()).filter((v) => v.length > 0)));
  return deduped;
}

export function parseHostnamesEnv(raw: string | undefined): HostnamesConfig {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.toLowerCase() === "true") return true;
  return trimmed
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}
