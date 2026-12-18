// Which addresses an agent's host-side tools may fetch from (docs/trustme.md#agent-computers): the public internet
// only. The computer's own network is held to the same by smolvm (--block-private); this covers what is fetched on the
// host for the agent: webfetch, every redirect included, and the pictures image and video tools take by URL.
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const privateRanges = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT, and Tailscale's tailnet
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, and cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3], // multicast and reserved
] as const)
  privateRanges.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["::", 127], // unspecified and loopback
  ["fc00::", 7], // unique local, and Tailscale's IPv6
  ["fe80::", 10],
  ["ff00::", 8],
  ["64:ff9b::", 96], // NAT64 can name any IPv4 address
  ["2001:db8::", 32],
] as const)
  privateRanges.addSubnet(network, prefix, "ipv6");

export type Resolve = (
  host: string,
  options: { all: true; verbatim: true },
) => Promise<{ address: string }[]>;

/** Whether `address` (an IP) is anywhere but the public internet. */
export function privateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return privateRanges.check(address, "ipv4");
  if (family !== 6) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return privateRanges.check(mapped[1]!, "ipv4");
  return privateRanges.check(address, "ipv6");
}

export const NOT_PUBLIC =
  "Agents can only reach the public internet, not this computer's network or the home network.";

/** How names are found and which addresses are refused; tests replace both. */
export interface Net {
  resolveHost?: Resolve;
  blocked?: (address: string) => boolean;
}

export type Pin = { address: string; family: 4 | 6 } | { refused: string };

/**
 * The one address `host` may be reached at, or why it may not: a name is resolved once and refused when any answer is
 * off the public internet. A fetch that connects to the returned address (webfetch.ts) can't be sent elsewhere by a name
 * that changes its answer.
 */
export async function publicAddress(
  host: string,
  { resolveHost = lookup, blocked = privateAddress }: Net = {},
): Promise<Pin> {
  const literal = isIP(host);
  if (literal)
    return blocked(host)
      ? { refused: NOT_PUBLIC }
      : { address: host, family: literal === 6 ? 6 : 4 };
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    !host.includes(".")
  )
    return { refused: NOT_PUBLIC };
  let answers: { address: string }[];
  try {
    answers = await resolveHost(host, { all: true, verbatim: true });
  } catch {
    return { refused: `Couldn't find ${host}.` };
  }
  const first = answers[0];
  if (!first || answers.some((answer) => blocked(answer.address))) return { refused: NOT_PUBLIC };
  return { address: first.address, family: isIP(first.address) === 6 ? 6 : 4 };
}

/**
 * Why `url` may not be fetched, or undefined when it may: not http(s), or its host is, or resolves to, an address off
 * the public internet. For URLs a tool passes on (pictures by URL); webfetch pins the address it checks (webfetch.ts).
 */
export async function urlRefusal(url: string, resolveHost?: Resolve): Promise<string | undefined> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "That isn't a web address.";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return NOT_PUBLIC;
  const pin = await publicAddress(
    parsed.hostname.replace(/^\[|\]$/g, ""),
    resolveHost ? { resolveHost } : {},
  );
  return "refused" in pin ? pin.refused : undefined;
}
