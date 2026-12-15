// Add host's probe: connect once to an address the user typed, read the daemon's
// serverId and hostname from its hello, close. Failures keep the client's reasons
// (DaemonConnectionTestError), including the auth failure. HostRegistry.probeAndUpsert then saves
// the address on the host with that serverId (docs/connected-hosts.md). A probe of a host's routes
// (a backup address's check) dials them staggered, primary first. Every probe closes once
// answered, so its hello is a `check`: the host's Devices page leaves it out.
import {
  DaemonAuthenticationError,
  DaemonClient,
  getDaemonAuthFailureReason,
  ROUTE_STAGGER_MS,
  RouteDialError,
  type DaemonAuthFailureReason,
} from "../client/daemon-client";
import { createClientId } from "../ids";
import { APP_VERSION } from "./connection";
import { needsRoutes, routedClientOptions, type RoutedHost } from "./routes";
import { appRoutePlatform } from "./websocket";
import { ensureLocalNetworkPermission } from "./local-network-permission";

export type { DaemonAuthFailureReason };

export interface HostProbeInput {
  /** A ws(s)://…/ws URL (normalizeHostUrl). */
  url: string;
  password?: string;
  /**
   * A host's routes to dial instead of `url` alone, staggered, primary first (a backup's check
   * passes the one encrypted route it checks).
   */
  routes?: RoutedHost;
  /**
   * A client id of the probe's own (default: a new one). The daemon reattaches a session by client
   * id, so a check beside a live client must not use the host's.
   */
  clientId?: string;
  /** Whole probe, including permission. Default: 4 s + 4 s + 250 ms, plus route staggers. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** A user-initiated Add Host or backup-address check may ask again after a denial. */
  retryAfterDenial?: boolean;
}

export interface HostProbeResult {
  serverId: string;
  hostname: string | null;
  version: string | null;
}

export type HostProber = (input: HostProbeInput) => Promise<HostProbeResult>;

/** Why a probe failed (the app's DaemonConnectionTestError). `message` is what to show. */
export class HostProbeError extends Error {
  readonly reason: string | null;
  readonly lastError: string | null;
  readonly authFailureReason: DaemonAuthFailureReason | null;
  readonly incompatibleProtocol: boolean;
  /** The daemon is slowing down repeated password attempts (close 1013 or hello timeout). */
  readonly helloDelayed: boolean;
  /**
   * The fixed code of the failure that spoke for the attempt (`RouteDialError.code`), such as
   * `e2ee_handshake_failed` or `connect_timeout`. Never transport text.
   */
  readonly failureCode: string | null;

  constructor(
    message: string,
    details: {
      reason: string | null;
      lastError: string | null;
      authFailureReason?: DaemonAuthFailureReason | null;
      incompatibleProtocol?: boolean;
      helloDelayed?: boolean;
      failureCode?: string | null;
    },
  ) {
    super(message);
    this.name = "HostProbeError";
    this.reason = details.reason;
    this.lastError = details.lastError;
    this.authFailureReason = details.authFailureReason ?? null;
    this.incompatibleProtocol = details.incompatibleProtocol ?? false;
    this.helloDelayed = details.helloDelayed ?? false;
    this.failureCode = details.failureCode ?? null;
  }
}

/** "Password required" / "Incorrect password" (DaemonAuthenticationError's messages). */
export function describeAuthFailure(reason: DaemonAuthFailureReason): string {
  return new DaemonAuthenticationError(reason).message;
}

/** The parts of a DaemonClient a probe uses (tests pass a fake). */
export interface ProbeClient {
  readonly lastError: string | null;
  readonly isAwaitingHello: boolean;
  readonly lastCloseCode: number | null;
  readonly authFailureReason?: DaemonAuthFailureReason | null;
  readonly incompatibleProtocol?: boolean;
  connect(reason?: "launch"): Promise<void>;
  close(): Promise<void>;
  getLastServerInfoMessage(): { serverId: string; hostname?: string | null; version?: string | null } | null;
}

const CONNECT_TIMEOUT_MS = 4000;
const HELLO_TIMEOUT_MS = 4000;
const quietLogger = { debug() {}, info() {}, warn() {}, error() {} };

function nonEmpty(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function isGeneric(value: string | null, includeUnable: boolean) {
  const lower = value?.toLowerCase();
  return lower === "transport error" || lower === "transport closed" || (includeUnable && lower === "unable to connect");
}

/** pickBestReason: a specific last error beats a generic transport reason. */
export function pickProbeReason(reason: string | null, lastError: string | null): string {
  if (isGeneric(reason, false) && lastError && !isGeneric(lastError, true)) return lastError;
  return reason ?? lastError ?? "Unable to connect";
}

function defaultClient(input: HostProbeInput): ProbeClient {
  const target =
    input.routes && needsRoutes(input.routes)
      ? routedClientOptions(input.routes, { ...appRoutePlatform(), primaryUrl: input.url })
      : null;
  return new DaemonClient({
    ...(target ?? { url: input.url }),
    clientId: input.clientId ?? createClientId(),
    check: true,
    // What core's connections send (host-runtime: "mobile").
    clientType: "mobile",
    appVersion: APP_VERSION,
    ...(input.password ? { password: input.password } : {}),
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    helloTimeoutMs: HELLO_TIMEOUT_MS,
    reconnect: { enabled: false },
    suppressSendErrors: true,
    logger: quietLogger,
  } as never) as unknown as ProbeClient;
}

/**
 * Asks for Android local-network access first, then connects once.
 * Rejects with `LocalNetworkPermissionError` (or `HostProbeError`, or the signal's reason).
 */
export function probeHost(
  input: HostProbeInput,
  deps: { createClient?: (input: HostProbeInput) => ProbeClient } = {},
): Promise<HostProbeResult> {
  const endpoints = input.routes ? input.routes.routes.map((route) => route.endpoint) : [input.url];
  const signal = input.signal;
  // The whole check's deadline: each later route starts up to one stagger after the one before.
  const stagger = Math.max(0, (input.routes?.routes.length ?? 1) - 1) * ROUTE_STAGGER_MS;
  const timeoutMs = input.timeoutMs ?? CONNECT_TIMEOUT_MS + HELLO_TIMEOUT_MS + 250 + stagger;
  return new Promise<HostProbeResult>((resolve, reject) => {
    let client: ProbeClient | undefined;
    let settled = false;
    const close = () => void client?.close().catch(() => undefined);
    const timer = setTimeout(() => {
      cleanup();
      const helloDelayed = client?.isAwaitingHello ?? false;
      close();
      reject(
        new HostProbeError("Connection timed out", {
          reason: "Connection timed out",
          lastError: client?.lastError ?? null,
          helloDelayed,
        }),
      );
    }, timeoutMs);
    const cleanup = () => {
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    const abort = () => {
      cleanup();
      reject(signal?.reason ?? new Error("The probe was cancelled."));
      close();
    };
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });

    const dial = async () => {
      for (const endpoint of endpoints) {
        if (settled) return;
        await ensureLocalNetworkPermission(endpoint, { retryAfterDenial: input.retryAfterDenial });
      }
      // The native prompt can outlive this probe. Its late answer must never start a dial.
      if (settled) return;
      const connection = (deps.createClient ?? defaultClient)(input);
      client = connection;
      await connection.connect("launch");
      if (settled) return;
      const info = connection.getLastServerInfoMessage();
      cleanup();
      close();
      if (!info || typeof info.serverId !== "string") {
        reject(
          new HostProbeError("Missing server info message", {
            reason: "Missing server info message",
            lastError: connection.lastError ?? null,
          }),
        );
        return;
      }
      resolve({ serverId: info.serverId, hostname: nonEmpty(info.hostname), version: nonEmpty(info.version) });
    };
    void dial().catch((error: unknown) => {
      if (settled) return;
      cleanup();
      if (!client) {
        reject(error);
        return;
      }
      const reason = nonEmpty(error instanceof Error ? error.message : String(error));
      const lastError = nonEmpty(client.lastError);
      const authFailureReason = getDaemonAuthFailureReason(error) ?? client.authFailureReason ?? null;
      const message = authFailureReason ? describeAuthFailure(authFailureReason) : pickProbeReason(reason, lastError);
      close();
      reject(
        new HostProbeError(message, {
          reason,
          lastError,
          authFailureReason,
          incompatibleProtocol: client.incompatibleProtocol ?? false,
          helloDelayed: client.lastCloseCode === 1013 || lastError === "Hello timed out",
          failureCode: error instanceof RouteDialError ? error.code : null,
        }),
      );
    });
  });
}
