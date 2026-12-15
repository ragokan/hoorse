// A pasted session reference: a session ID, an `@session:` mention, an `opencode://session/<id>` link or a
// Hoorse link names a session; the palette looks it up on each connected host it can be on and lists what
// it finds, one row per host.
import { trustme } from "#trustme";
import type { SessionInfo } from "../../../core";

/** A pasted session reference: the session, and the host when a Hoorse link names one. */
export interface SessionIdQuery {
  sessionID: string;
  /** Only a Hoorse link names a host. Every other form is looked up on every saved host. */
  serverId: string | null;
}

// OpenCode generates `ses_` and 26 base62 characters. Its own lookups take any `ses_` ID longer than 20
// characters (`parseSessionID` in @opencode/util 2.4.4), so the suffix needs 17 or more. Hoorse's wire
// carries a session ID of at most 256 characters (`OpenCodeSessionIdSchema`), the limit of an event demand,
// so a longer one could be neither followed nor opened, and is not looked up.
const MAX_SESSION_ID = 256;
const SESSION_ID = new RegExp(`^ses_[0-9A-Za-z]{17,${MAX_SESSION_ID - "ses_".length}}$`);
const MENTION = "@session:";
// The desktop apps claim these schemes.
const HOORSE_SCHEMES = new Set(["hoorse:", "hoorse-beta:", ...(trustme ? [`${trustme.scheme}:`] : [])]);

/** Where this app's own pages are served from: a scheme and an authority. */
export interface AppAddress {
  protocol: string;
  host: string;
}

/**
 * This app's own address (`appAddress`). The NSH app serves no pages of its own: its Hoorse links are the
 * custom-scheme ones.
 */
export const APP_ADDRESS: AppAddress | null = null;

function anyHost(sessionID: string | null): SessionIdQuery | null {
  return sessionID !== null && SESSION_ID.test(sessionID) ? { sessionID, serverId: null } : null;
}

function onHost(serverId: string | null, sessionID: string | null): SessionIdQuery | null {
  return serverId && sessionID !== null && SESSION_ID.test(sessionID) ? { sessionID, serverId } : null;
}

/** A link's path segments, still encoded. One trailing slash is allowed; an empty segment is not. */
function pathSegments(pathname: string): string[] | null {
  const segments = pathname.split("/");
  if (segments.shift() !== "") return null;
  if (segments.at(-1) === "") segments.pop();
  return segments.length && segments.every(Boolean) ? segments : null;
}

/**
 * One path segment, decoded once, as the route builders encode it. A malformed escape makes the link
 * unreadable; an escape that decodes to another escape or a separator stays literal text.
 */
function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

// The URL parser repairs malformed text before the checks below can see it: it drops tabs and newlines
// anywhere, resolves `.` and `..` segments, encoded ones too, reads `\` as `/` on web schemes and encodes
// stray characters. A link must be text the parser leaves as it is.
/** A control character, a space or a backslash: text the parser would drop or rewrite. */
function repairable(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code <= 0x20 || code === 0x7f || char === "\\") return true;
  }
  return false;
}

/** The path as written: what follows the scheme and authority, up to a query or fragment. */
function writtenPath(text: string): string | null {
  return /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*([^?#]*)/.exec(text)?.[1] ?? null;
}

function parseUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** `opencode://session/<id>`: looked up on every saved host. */
function openCodeLink(url: URL, path: string[]): SessionIdQuery | null {
  if (url.host !== "session" || url.search || path.length !== 1) return null;
  return anyHost(decodeSegment(path[0]!));
}

/** `hoorse://h/<host>/s/<id>`, as the desktop apps claim it. */
function deepLink(url: URL, path: string[]): SessionIdQuery | null {
  if (url.search || path.length !== 3 || path[1] !== "s") return null;
  return onHost(decodeSegment(path[0]!), decodeSegment(path[2]!));
}

/** The app's own address for a session, or History's read-only open of one. */
function appLink(url: URL, path: string[]): SessionIdQuery | null {
  if (url.search && url.search !== "?archived=1") return null;
  if (path.length !== 4 || path[0] !== "h" || path[2] !== "s") return null;
  return onHost(decodeSegment(path[1]!), decodeSegment(path[3]!));
}

/** The session an OpenCode or Hoorse link names, or null for any other text. */
function parseLink(text: string, app: AppAddress | null): SessionIdQuery | null {
  if (repairable(text)) return null;
  const url = parseUrl(text);
  if (!url || url.username || url.password || url.hash) return null;
  if (writtenPath(text) !== url.pathname) return null;
  const path = pathSegments(url.pathname);
  if (!path) return null;
  if (url.protocol === "opencode:") return openCodeLink(url, path);
  if (HOORSE_SCHEMES.has(url.protocol) && url.host === "h") return deepLink(url, path);
  // Another origin with the same path is another site, not this app.
  if (app && url.protocol === app.protocol && url.host === app.host) return appLink(url, path);
  return null;
}

/**
 * The session a whole query names, or null. Takes a session ID, an `@session:` mention, an
 * `opencode://session/<id>` link, a Hoorse link (`hoorse://h/<host>/s/<id>`) and, where the app has one, its
 * own address for a session. Text around the reference makes it an ordinary search.
 */
export function parseSessionIdQuery(text: string, app: AppAddress | null = APP_ADDRESS): SessionIdQuery | null {
  const value = text.trim();
  if (value.startsWith(MENTION)) return anyHost(value.slice(MENTION.length));
  return anyHost(value) ?? parseLink(value, app);
}

export function sameSessionIdQuery(left: SessionIdQuery | null, right: SessionIdQuery | null): boolean {
  return left?.sessionID === right?.sessionID && left?.serverId === right?.serverId;
}

export interface SessionIdHost {
  serverId: string;
  label: string;
  /** The host is connected now. A host that isn't is skipped. */
  online: boolean;
}

/** The hosts a query is looked up on: the one its link names, or every saved host. */
export function sessionIdHosts<Host extends { serverId: string }>(query: SessionIdQuery, hosts: readonly Host[]): Host[] {
  return query.serverId === null ? [...hosts] : hosts.filter((host) => host.serverId === query.serverId);
}

/** One host's lookup, as its read stands. */
export type SessionIdRead =
  | { status: "pending" }
  | { status: "found"; session: SessionInfo }
  | { status: "missing" }
  | { status: "failed"; message: string };

export interface SessionIdMatch {
  serverId: string;
  label: string;
  session: SessionInfo;
}

export interface SessionIdLookup {
  query: SessionIdQuery;
  /** In saved-host order. The same ID on several hosts is a match on each. */
  matches: SessionIdMatch[];
  /** A lookup is in flight on a connected host. */
  checking: boolean;
  failed: { label: string; message: string }[];
  /** The connected hosts the lookup covers: the one a link names, or every saved host. */
  hosts: string[];
  /** A Hoorse link names a host this device has not saved. */
  unknownHost: boolean;
}

/** `hosts` and `reads` are parallel: each host's read for the query. Offline hosts are skipped. */
export function resolveSessionIdLookup(
  query: SessionIdQuery,
  hosts: readonly SessionIdHost[],
  reads: readonly SessionIdRead[],
): SessionIdLookup {
  const lookup: SessionIdLookup = {
    query,
    matches: [],
    checking: false,
    failed: [],
    hosts: [],
    unknownHost: query.serverId !== null && hosts.length === 0,
  };
  for (const [index, host] of hosts.entries()) {
    if (!host.online) continue;
    lookup.hosts.push(host.label);
    const read = reads[index] ?? { status: "pending" };
    if (read.status === "found") lookup.matches.push({ serverId: host.serverId, label: host.label, session: read.session });
    else if (read.status === "failed") lookup.failed.push({ label: host.label, message: read.message });
    else if (read.status === "pending") lookup.checking = true;
  }
  return lookup;
}

/** What the palette says about a lookup beside its matches, or null when the matches say it all. */
export function sessionIdNotice(lookup: SessionIdLookup): string | null {
  if (lookup.unknownHost) return "This link's host isn't saved on this device.";
  const lines: string[] = [];
  for (const failure of lookup.failed) lines.push(`Couldn't look up the session on ${failure.label}: ${failure.message}`);
  if (lookup.checking) lines.push("Looking up the session...");
  else if (!lookup.matches.length && !lookup.failed.length)
    lines.push(lookup.hosts.length === 1 ? `No session with this ID on ${lookup.hosts[0]}.` : "No session with this ID on your hosts.");
  return lines.length ? lines.join("\n") : null;
}