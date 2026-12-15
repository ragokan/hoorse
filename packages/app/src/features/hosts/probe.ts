// Add host's probe and save (host-runtime probeAndUpsertDirectConnection) over core: `probeHost` connects
// once and reads the daemon's serverId and hostname; `HostRegistry.probeAndUpsert` then saves the address on
// the host with that serverId, or a new saved host (docs/connected-hosts.md: a host is its daemon's serverId).
// What stays here is the form's rules and the failure copy (direct-connection-form.ts,
// connection-failure-copy.ts), and a replaceable prober for tests and the dev entry.
import {
  parseConnectionUri,
  serializeConnectionUri,
  serializeConnectionUriForStorage,
  DEFAULT_DAEMON_PORT,
} from "@hoorse/protocol/daemon-endpoints";
import { HostProbeError, normalizeHostUrl, probeHost, type Core, type HostProber } from "../../core";

export { DEFAULT_DAEMON_PORT, HostProbeError, type HostProber };

/** The registry refused the write (host-runtime HostSaveError). */
export class HostSaveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostSaveError";
  }
}

let prober: HostProber = probeHost;

/** Replaces the prober (tests and the dev entry use a fake one); core's `probeHost` by default. */
export function configureHostProber(next: HostProber): () => void {
  const previous = prober;
  prober = next;
  return () => {
    prober = previous;
  };
}

export function currentHostProber(): HostProber {
  return prober;
}

// ---- the form's rules (direct-connection-host.ts, direct-connection-form.ts) ------------------

export interface DirectConnectionDraft {
  host: string;
  port: string;
  useTls: boolean;
  password: string;
}

export interface PreparedDirectConnection {
  uri: string;
  endpoint: string;
  useTls: boolean;
  password?: string;
}

export type DirectConnectionField = "host" | "port" | "uri";
export type DirectConnectionIssues = Partial<Record<DirectConnectionField, string>>;

export const DIRECT_CONNECTION_LABELS = {
  hostRequired: "Host is required",
  hostIsUri: "Host is an address, not a connection URI. Paste the URI into Advanced \u2192 URI.",
  invalidPort: "Port must be between 1 and 65535",
  invalidConnection: "Invalid connection",
  failedToConnect: (endpoint: string) => `We failed to connect to ${endpoint}.`,
  noAdditionalDetails: (detail: string) => `${detail} (no additional details provided)`,
  timedOut: "Connection timed out. Check the host/port and your network.",
  helloDelayed: "The daemon may be slowing down repeated password attempts. Try again in a few seconds.",
  refused: "Connection refused. Is the server running at this address?",
  hostNotFound: "Host not found. Check the hostname and try again.",
  hostUnreachable: "Host is unreachable. Check your network and firewall.",
  tlsError: "TLS error. Direct connections use SSL only when a TLS terminator is in front of the daemon.",
  unableToConnect: "Unable to connect. Check the host/port and that the daemon is reachable.",
} as const;

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;
const BRACKETED_IPV6_PATTERN = /^\[([^\]]*)\](?::(\d*))?$/;
const HOST_WITH_PORT_PATTERN = /^([^:]+):(\d+)$/;

/** Users paste `host:port` or a whole URL into the host field: reduce it to a host (and port). */
export function normalizeDirectConnectionHost(input: string): { host: string; port: string | null; isIpv6: boolean } {
  let host = input.trim().replace(SCHEME_PATTERN, "");
  const suffixIndex = host.search(/[/?#]/);
  if (suffixIndex !== -1) host = host.slice(0, suffixIndex);
  const bracketed = BRACKETED_IPV6_PATTERN.exec(host);
  if (bracketed) return { host: bracketed[1] ?? "", port: bracketed[2] || null, isIpv6: true };
  const hostWithPort = HOST_WITH_PORT_PATTERN.exec(host);
  if (hostWithPort) return { host: hostWithPort[1] ?? "", port: hostWithPort[2] ?? null, isIpv6: false };
  return { host, port: null, isIpv6: host.split(":").length > 2 };
}

export function directConnectionHostIssues(draft: Pick<DirectConnectionDraft, "host" | "port">): DirectConnectionIssues {
  // Reading a URI here would keep its host and port and drop its SSL and password, so it is refused.
  if (draft.host.includes("://")) return { host: DIRECT_CONNECTION_LABELS.hostIsUri };
  const normalized = normalizeDirectConnectionHost(draft.host);
  const port = Number((normalized.port ?? draft.port).trim());
  const issues: DirectConnectionIssues = {};
  if (!normalized.host) issues.host = DIRECT_CONNECTION_LABELS.hostRequired;
  if (!Number.isInteger(port) || port < 1 || port > 65535) issues.port = DIRECT_CONNECTION_LABELS.invalidPort;
  return issues;
}

export function buildDirectConnectionUri(draft: DirectConnectionDraft): string {
  const issues = directConnectionHostIssues(draft);
  const issue = issues.host ?? issues.port;
  if (issue) throw new Error(issue);
  const normalized = normalizeDirectConnectionHost(draft.host);
  const port = Number((normalized.port ?? draft.port).trim());
  return serializeConnectionUriForStorage({
    host: normalized.host,
    port,
    isIpv6: normalized.isIpv6,
    useTls: draft.useTls,
    ...(draft.password ? { password: draft.password } : {}),
  } as never);
}

export function prepareDirectConnection(draft: DirectConnectionDraft): PreparedDirectConnection {
  const parsed = parseConnectionUri(buildDirectConnectionUri(draft));
  const endpoint = parsed.isIpv6 ? `[${parsed.host}]:${parsed.port}` : `${parsed.host}:${parsed.port}`;
  return {
    uri: serializeConnectionUri(parsed),
    endpoint,
    useTls: parsed.useTls,
    ...(parsed.password ? { password: parsed.password } : {}),
  };
}

export function draftFromConnectionUri(uri: string): DirectConnectionDraft {
  const parsed = parseConnectionUri(uri);
  return { host: parsed.host, port: String(parsed.port), useTls: parsed.useTls, password: parsed.password ?? "" };
}

export function directConnectionIssues(input: { advanced: boolean; draft: DirectConnectionDraft; uri: string }): DirectConnectionIssues {
  if (input.advanced) {
    try {
      prepareDirectConnection(draftFromConnectionUri(input.uri));
      return {};
    } catch (error) {
      return { uri: error instanceof Error ? error.message : DIRECT_CONNECTION_LABELS.invalidConnection };
    }
  }
  return directConnectionHostIssues(input.draft);
}

/** A field's problem once it was edited; every problem once the user tried to connect. */
export function visibleDirectConnectionIssues(input: {
  issues: DirectConnectionIssues;
  touched: Partial<Record<DirectConnectionField, boolean>>;
  attempted: boolean;
}): DirectConnectionIssues {
  const visible: DirectConnectionIssues = {};
  for (const field of ["host", "port", "uri"] as const) {
    const message = input.issues[field];
    if (message && (input.attempted || input.touched[field])) visible[field] = message;
  }
  return visible;
}

/** formatTechnicalTransportDetails: the distinct details, or "(no additional details provided)" for generic ones. */
function technicalDetails(details: (string | null)[]): string | null {
  const unique = [...new Set(details.map((v) => (v && v.trim() ? v.trim() : null)).filter((v): v is string => !!v))];
  if (unique.length === 0) return null;
  if (unique.every((v) => ["transport error", "transport closed"].includes(v.toLowerCase()))) {
    return DIRECT_CONNECTION_LABELS.noAdditionalDetails(unique[0]!);
  }
  return unique.join(" — ");
}

/** connection-failure-copy.ts buildConnectionFailureCopy, over core's `HostProbeError`. */
export function buildConnectionFailureCopy(endpoint: string, error: unknown): { title: string; detail: string | null; raw: string | null } {
  const labels = DIRECT_CONNECTION_LABELS;
  const title = labels.failedToConnect(endpoint);
  const normalize = (value: string | null | undefined) => (value && value.trim() ? value.trim() : null);
  let raw: string | null = null;
  if (error instanceof HostProbeError) raw = technicalDetails([error.reason, error.lastError]) ?? normalize(error.message);
  else if (error instanceof Error) raw = normalize(error.message);
  const lower = raw?.toLowerCase() ?? "";
  let detail: string;
  if (error instanceof HostProbeError && error.authFailureReason) detail = error.message;
  else if (error instanceof HostProbeError && error.helloDelayed) detail = labels.helloDelayed;
  else if (lower.includes("timed out")) detail = labels.timedOut;
  else if (lower.includes("econnrefused") || lower.includes("connection refused") || lower.includes("err_connection_refused"))
    detail = labels.refused;
  else if (/unable to resolve host|enotfound/.test(lower)) detail = labels.hostNotFound;
  else if (["certificate", "certpathvalidator", "trust anchor", "tls", "ssl"].some((w) => lower.includes(w))) detail = labels.tlsError;
  else if (lower.includes("not found")) detail = labels.hostNotFound;
  else if (lower.includes("ehostunreach") || lower.includes("host is unreachable")) detail = labels.hostUnreachable;
  else detail = labels.unableToConnect;
  return { title, detail, raw };
}

export function describeConnectionFailure(endpoint: string, error: unknown): string {
  if (error instanceof HostSaveError) return error.message;
  const { title, detail, raw } = buildConnectionFailureCopy(endpoint, error);
  if (raw && detail && raw !== detail) return `${title}\n${detail}\nDetails: ${raw}`;
  if (detail) return `${title}\n${detail}`;
  return title;
}

/**
 * Probes `connection`, then saves it on the host its daemon names (`HostRegistry.probeAndUpsert`): that
 * host moves to the new address, else a new remote host named after the daemon's hostname. Probe failures
 * are core's `HostProbeError`; a failed save is a `HostSaveError`.
 */
export async function probeAndUpsertDirectConnection(
  core: Core,
  connection: PreparedDirectConnection,
  probe: HostProber = prober,
): Promise<{ hostId: string; serverId: string; hostname: string | null; isNewHost: boolean }> {
  const url = normalizeHostUrl(`${connection.useTls ? "wss" : "ws"}://${connection.endpoint}`);
  // Probe first, so a failed probe is never mistaken for a failed save.
  const probed = { answered: false };
  const remember: HostProber = async (input) => {
    const result = await probe(input);
    probed.answered = true;
    return result;
  };
  try {
    const result = await core.registry.probeAndUpsert(
      { url, ...(connection.password ? { password: connection.password } : {}) },
      { probe: remember },
    );
    return { hostId: result.entry.id, serverId: result.serverId, hostname: result.hostname, isNewHost: result.isNewHost };
  } catch (error) {
    if (!probed.answered) throw error;
    throw new HostSaveError(`Couldn't save the host: ${error instanceof Error ? error.message : String(error)}`);
  }
}
