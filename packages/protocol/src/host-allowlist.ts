// The daemon's Host allowlist (docs/security.md#network-and-admission): the Host values it accepts
// with no entry, and what a `daemon.hostnames` entry adds. The daemon's Host check and the start,
// reload and desktop checks read these, so they agree on what an entry admits.

/** "example.com." is the same name as "example.com": lower case, without one trailing dot. */
export function normalizeHostname(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, "");
}

const IPV4_OCTET = String.raw`(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)`;
const IPV4 = new RegExp(String.raw`^${IPV4_OCTET}(?:\.${IPV4_OCTET}){3}$`);

/** As Node's `net.isIPv4` reads one, without Node (host-allowlist.test.ts compares them). */
export function isIPv4(value: string): boolean {
  return IPV4.test(value);
}

/**
 * As Node's `net.isIPv6` reads one: eight groups of up to four hex digits, or fewer around one `::`,
 * the last two optionally an IPv4 address, and an optional `%zone`.
 */
export function isIPv6(value: string): boolean {
  const zone = value.indexOf("%");
  if (zone !== -1 && !/^%[0-9a-z\-.:]+$/i.test(value.slice(zone))) return false;
  const halves = (zone === -1 ? value : value.slice(0, zone)).split("::");
  if (halves.length > 2) return false;
  const groups = (half: string) => (half === "" ? [] : half.split(":"));
  const head = groups(halves[0]!);
  const tail = halves.length === 2 ? groups(halves[1]!) : [];
  const all = [...head, ...tail];
  // Only the address's last group can be an IPv4 address, which takes the room of two.
  const last = halves.length === 2 ? tail.at(-1) : head.at(-1);
  let room = all.length;
  if (last?.includes(".")) {
    if (!isIPv4(last)) return false;
    all.pop();
    room += 1;
  }
  if (!all.every((group) => /^[0-9a-f]{1,4}$/i.test(group))) return false;
  return halves.length === 2 ? room <= 7 : room === 8;
}

/** What the daemon accepts with no entry: localhost, *.localhost and every IP address. */
export function isDefaultAllowedHostname(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    isIPv4(hostname) ||
    isIPv6(hostname)
  );
}

/**
 * Whether a Host's normalized hostname matches one entry: the name itself, or with a leading dot,
 * the name and every name under it.
 */
export function matchesHostnamePattern(hostname: string, pattern: string): boolean {
  const normalized = normalizeHostname(pattern);
  if (!normalized) return false;
  if (normalized.startsWith(".")) {
    const base = normalized.slice(1);
    return base !== "" && (hostname === base || hostname.endsWith(`.${base}`));
  }
  return hostname === normalized;
}

/** Why an entry can't be a `daemon.hostnames` or `daemon.encryptedHostnames` entry. */
export type HostnameEntryProblem =
  | "scheme"
  | "port"
  | "path"
  | "wildcard"
  | "brackets"
  | "non_ascii"
  | "invalid";

const DNS_NAME = /^\.?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?$/i;

/**
 * Null for an entry a Host can match: a DNS name or an IPv4 address, with an optional leading dot
 * (the name and its subdomains) or trailing dot, or an IPv6 address without brackets. A Host
 * carries an internationalised name in punycode (`xn--`), so the entry must too.
 */
export function hostnameEntryProblem(entry: string): HostnameEntryProblem | null {
  const value = entry.trim();
  if (value.length > 0 && value.length <= 253 && (DNS_NAME.test(value) || isIPv6(value)))
    return null;
  if (/\P{ASCII}/u.test(value)) return "non_ascii";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return "scheme";
  if (value.includes("/")) return "path";
  if (value.includes("*")) return "wildcard";
  if (value.includes("[") || value.includes("]")) return "brackets";
  if (/:\d+$/.test(value)) return "port";
  return "invalid";
}

/**
 * Whether a valid entry admits a Host the defaults don't. That is what a tunnel or proxy could serve
 * the daemon under: `.127.0.0.1` admits `evil.127.0.0.1`, while an IP address or `.localhost` admits
 * nothing the defaults don't already.
 */
export function admitsBeyondDefaults(entry: string): boolean {
  const normalized = normalizeHostname(entry);
  if (!normalized.startsWith(".")) return !isDefaultAllowedHostname(normalized);
  // A dot entry admits its base and every name under it. Only the names under "localhost" are all
  // default; no name under an IP address is one.
  const base = normalized.slice(1);
  return base !== "localhost" && !base.endsWith(".localhost");
}
