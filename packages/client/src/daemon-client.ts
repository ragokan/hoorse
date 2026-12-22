import type { MachineSort } from "@hoorse/protocol/machine";
import type { GitDiffResponse, GitStatusResponse } from "@hoorse/protocol/git";
export type { TimelineReadKind } from "./opencode/tunnel.js";
import { BinaryFileReads, type FileReadResult } from "./file-reads.js";
import { RetryInterruptGate } from "./connection/retry-interrupt.js";
import { MessageWaiters } from "./connection/waiters.js";
export { RetryInterruptGate } from "./connection/retry-interrupt.js";
import { hasTimingClockGap } from "@hoorse/protocol/request-timing";
import { replyType, type ReplyType } from "@hoorse/protocol/replies";

import { DaemonMessageTooLargeError } from "./daemon-client-transport-utils.js";
import { OpenCodeTunnel } from "./opencode/tunnel.js";

import {
  OwnedSubscriptions,
  SubscriptionReleasedError,
  type OwnedSubscription,
} from "./connection/owned.js";

import { ArkErrors } from "arktype/runtime";

import { MAX_WEBSOCKET_MESSAGE_BYTES } from "@hoorse/protocol/websocket-message-limit";

import {
  parseServerInfoStatusPayload,
  RestartRequestedStatusPayloadSchema,
  SessionInboundMessageSchema,
  type ServerInfoStatusPayload,
} from "@hoorse/protocol/messages";

import { validateWSOutboundMessage } from "@hoorse/protocol/validation/ws-outbound";

import type {
  FileDownloadTokenResponse,
  FileUploadResponse,
  FileExplorerResponse,
  FileVersion,
  DirectorySuggestionsResponse,
  DaemonGetStatusResponse,
  DaemonConfigReloadResponse,
  DaemonLogsListResponse,
  ProblemLogTarget,
  SessionInboundMessage,
  SessionOutboundMessage,
} from "@hoorse/protocol/messages";

import type { MutableDaemonConfig } from "@hoorse/protocol/messages";

import { asUint8Array } from "@hoorse/protocol/binary-frames/bytes";
import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
} from "@hoorse/protocol/binary-frames/file-transfer";
import {
  COMPRESSED_TEXT_OPCODE,
  TEXT_COMPRESSION_ENCODING,
} from "@hoorse/protocol/binary-frames/compressed-text";

import {
  createWebSocketTransportFactory,
  decodeMessageData,
  defaultWebSocketFactory,
  describeTransportClose,
  describeTransportError,
  type DaemonTransport,
  type DaemonTransportFactory,
  type WebSocketFactory,
} from "./daemon-client-transport.js";
import {
  describeRouteFailure,
  isActionableRouteFailure,
  pickRouteFailure,
  ROUTE_STAGGER_MS,
  RouteDial,
  RouteDialError,
  routeTransport,
  type DaemonRoute,
  type RouteAttemptEvidence,
  type RouteFailure,
  type RouteFailureDetail,
  type RouteOutcome,
} from "./route-dialer.js";
export {
  describeRouteFailure,
  dialRoutes,
  pickRouteFailure,
  RouteDial,
  RouteDialError,
  ROUTE_STAGGER_MS,
  type DaemonRoute,
  type DialRoutesOptions,
  type DialRoutesResult,
  type RouteAttemptEvidence,
  type RouteDialClock,
  type RouteFailure,
  type RouteFailureDetail,
  type RouteOutcome,
  type RouteWin,
} from "./route-dialer.js";

export interface Logger {
  debug(obj: object, msg?: string): void;
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

const consoleLogger: Logger = {
  debug: () => {},
  info: (obj, msg) => console.log(msg, obj),
  warn: (obj, msg) => console.warn(msg, obj),
  error: (obj, msg) => console.error(msg, obj),
};

const perfNow: () => number = () => performance.now();

function normalizePassword(value: string | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  return value.length > 0 ? value : null;
}

type HelloAuth =
  | { kind: "password"; password: string }
  | { kind: "localCredential"; token: string }
  | undefined;

export type DaemonAuthFailureReason = "password_required" | "incorrect_password";

export class DaemonAuthenticationError extends Error {
  readonly reason: DaemonAuthFailureReason;

  constructor(reason: DaemonAuthFailureReason) {
    super(reason === "password_required" ? "Password required" : "Incorrect password");
    this.name = "DaemonAuthenticationError";
    this.reason = reason;
  }
}

export function getDaemonAuthFailureReason(error: unknown): DaemonAuthFailureReason | null {
  return error instanceof DaemonAuthenticationError ? error.reason : null;
}

function chooseConnectionAuth(
  config: DaemonClientConfig,
  localCredential: string | undefined,
): HelloAuth {
  const password = normalizePassword(config.password);
  let helloAuth: HelloAuth;
  if (localCredential) helloAuth = { kind: "localCredential", token: localCredential };
  else if (password) helloAuth = { kind: "password", password };
  return helloAuth;
}

function resolveConnectionAuth(
  config: DaemonClientConfig,
): ReturnType<typeof chooseConnectionAuth> | Promise<ReturnType<typeof chooseConnectionAuth>> {
  const resolution = config.localCredential?.();
  if (resolution instanceof Promise) {
    return resolution.then((credential) => chooseConnectionAuth(config, credential));
  }
  return chooseConnectionAuth(config, resolution);
}

function extractCorrelatedResponseIdentity(input: unknown): CorrelatedResponseIdentity | null {
  if (!input || typeof input !== "object") {
    return null;
  }

  const envelope = input as { type?: unknown; message?: unknown };
  if (envelope.type !== "session" || !envelope.message || typeof envelope.message !== "object") {
    return null;
  }

  const message = envelope.message as { type?: unknown; payload?: unknown };
  if (
    typeof message.type !== "string" ||
    !(
      message.type === "rpc_error" ||
      message.type.endsWith("_response") ||
      message.type.endsWith(".response") ||
      message.type.endsWith("/response")
    )
  ) {
    return null;
  }
  if (!message.payload || typeof message.payload !== "object") {
    return null;
  }

  const payload = message.payload as { requestId?: unknown };
  if (typeof payload.requestId !== "string") {
    return null;
  }

  return {
    requestId: payload.requestId,
    responseType: message.type,
  };
}

export type ConnectionState =
  | { status: "idle" }
  | { status: "connecting"; attempt: number; reason: ConnectionAttemptReason }
  | { status: "connected" }
  | { status: "disconnected"; reason?: string; nextRetryAt?: string; failureCode?: string }
  | { status: "disposed" };

export type ConnectionAttemptReason =
  | "launch"
  | "foreground"
  | "focus"
  | "host_open"
  | "manual_retry"
  | "quick_retry"
  | "system_resume"
  | "notification"
  | "hosts_view"
  | "network_change"
  | "retry"
  | "backoff";

interface ConnectionAttempt {
  reason: ConnectionAttemptReason;
  startedAt: number;
  openedAt: number | null;
  backoffMs: number;
  wake?: object;
  wallStartedAt: number;
  /** One entry per configured route, in route order. */
  routes: RouteAttemptEvidence[];
  routeId: string | null;
  /** A route of this attempt reached another daemon. */
  mismatch?: string;
  /** The backup route a switch to the primary left. */
  switchFrom?: string;
}

interface RouteEntry {
  route: DaemonRoute;
  index: number;
}

interface PrimaryRouteCheck {
  timer: ReturnType<typeof setTimeout> | null;
  dial: RouteDial | null;
  /** The primary, open without hello, while the client waits for quiet. */
  transport: DaemonTransport | null;
  openMs: number;
  quietUntil: number;
  cleanup: Array<() => void>;
}

/** The single route a `url` config stands for. */
export const DEFAULT_ROUTE_ID = "default";

export interface DaemonClientConfig {
  sessionPermissions?: import("@hoorse/protocol/messages").DaemonPermission[];
  /** One-route shorthand for `routes`. Supply exactly one of the two. */
  url?: string;
  /**
   * Ordered, non-empty: the primary first. Each attempt starts route 0 at once and the next route
   * after `routeStaggerMs` or when the previous one fails. The first to open sends hello.
   */
  routes?: DaemonRoute[];
  /** Builds a route's transport, for example wrapping an encrypted route. Defaults to `transportFactory`. */
  transportFactoryForRoute?: (route: DaemonRoute) => DaemonTransportFactory;
  routeStaggerMs?: number;
  /** Admitted on a backup route, check the primary and move back to it when the client is idle. */
  returnToPrimary?: boolean;
  clientId: string;
  clientType?: "mobile" | "browser" | "cli" | "mcp";
  appVersion?: string;
  /** How this device names itself on the host's Devices page. */
  clientInfo?: import("@hoorse/protocol/connected-clients").HelloClientInfo;
  /** A one-off check that closes once answered; the host's Devices page leaves it out. */
  check?: boolean;
  password?: string;
  localCredential?: () => string | undefined | Promise<string | undefined>;
  suppressSendErrors?: boolean;
  transportFactory?: DaemonTransportFactory;
  webSocketFactory?: WebSocketFactory;
  logger?: Logger;
  connectTimeoutMs?: number;
  /** If set, restart the deadline after upgrade to bound authenticated hello separately. */
  helloTimeoutMs?: number;
  /**
   * Reads compressed text frames (`binary-frames/compressed-text.ts`); the hello asks the daemon for
   * them only when this is set. Apps pass it; other clients keep permessage-deflate.
   */
  createTextFrameReader?: () => TextFrameReader;
  reconnect?: {
    enabled?: boolean;
    quickForegroundRetry?: boolean;
    baseDelayMs?: number;
    maxDelayMs?: number;
    /** Raise the cap after a prolonged outage. */
    prolongedOffline?: { afterMs: number; maxDelayMs: number };
  };
}

/** One socket's compressed text frames, in order (`binary-frames/compressed-text.ts`). */
export interface TextFrameReader {
  /**
   * Returns the frame's text, now or later. Fails for a frame it cannot read, and for every frame
   * after.
   */
  read(frame: Uint8Array): string | Promise<string>;
}

type DirectorySuggestionsPayload = DirectorySuggestionsResponse["payload"];

type FileExplorerPayload = FileExplorerResponse["payload"];

export type FileExplorerDirectoryPayload = NonNullable<FileExplorerPayload["directory"]>;

export type { FileReadResult } from "./file-reads.js";

export interface FileUploadInput {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array | ArrayBuffer;
  modifiedAt?: string;
  requestId?: string;
  chunkSize?: number;
}

export type FileUploadResult = FileUploadResponse["payload"];

type FileDownloadTokenPayload = FileDownloadTokenResponse["payload"];

type DaemonStatusPayload = DaemonGetStatusResponse["payload"];

type RestartRequestedStatusPayload = typeof RestartRequestedStatusPayloadSchema.infer;

export interface DaemonStatusOptions {
  requestId?: string;
  timeout?: number;
}

interface CorrelatedResponseIdentity {
  requestId: string;
  responseType?: string;
}

type RpcWaitResult<T> = { kind: "ok"; value: T } | { kind: "error"; error: DaemonRpcError };

type CorrelatedResponseMessage = Extract<
  SessionOutboundMessage,
  { payload: { requestId: string } }
>;

type CorrelatedResponseType = CorrelatedResponseMessage["type"];

type CorrelatedResponsePayloads = {
  [Message in CorrelatedResponseMessage as Message["type"]]: Message["payload"];
};

type CorrelatedResponsePayload<TType extends CorrelatedResponseType> =
  CorrelatedResponsePayloads[TType];

type ConnectedClientsSubscription = OwnedSubscription<
  CorrelatedResponsePayload<"daemon.clients.subscribe.response">
>;
type CallType = {
  [T in SessionInboundMessage["type"]]: ReplyType<T> extends CorrelatedResponseType ? T : never;
}[SessionInboundMessage["type"]];

type CallMessage<T extends CallType> = Omit<
  Extract<typeof SessionInboundMessageSchema.inferIn, { type: T }>,
  "requestId"
> & { type: T };

type CallPayload<T extends CallType> = CorrelatedResponsePayload<
  Extract<ReplyType<T>, CorrelatedResponseType>
>;

type WithoutRequestId<P> = P extends unknown ? Omit<P, "requestId"> : never;

function isResponseOf<TType extends CorrelatedResponseType>(
  message: SessionOutboundMessage,
  type: TType,
): message is CorrelatedResponseMessage & {
  type: TType;
  payload: CorrelatedResponsePayload<TType>;
} {
  return message.type === type;
}

/** The protocol names a request's reply after it (`replies.ts` enforces the exceptions). */
function callResponseType<T extends CallType>(
  requestType: T,
): Extract<ReplyType<T>, CorrelatedResponseType>;
function callResponseType(requestType: string): string {
  return replyType(requestType);
}

// TypeScript cannot see that omitting a key distributes over a generic payload's union.
function withoutRequestId<P extends { requestId: string }>(payload: P): WithoutRequestId<P>;
function withoutRequestId(payload: { requestId: string }): object {
  const { requestId: _requestId, ...rest } = payload;
  return rest;
}

export class DaemonConnectionError extends Error {
  readonly serverId?: string;
  readonly outcome?: "unknown";
  constructor(
    message: string,
    readonly code: "DAEMON_CONNECTION_LOST" | "DAEMON_REQUEST_TIMEOUT" = "DAEMON_CONNECTION_LOST",
    context?: { serverId?: string; outcome?: "unknown"; cause?: Error },
  ) {
    super(message, context?.cause ? { cause: context.cause } : undefined);
    this.serverId = context?.serverId;
    this.outcome = context?.outcome;
    this.name = "DaemonConnectionError";
  }
}

export class DaemonClientClosedError extends Error {
  constructor() {
    super("Daemon client closed");
    this.name = "DaemonClientClosedError";
  }
}

class DaemonRpcError extends Error {
  readonly requestId: string;
  readonly requestType?: string;
  readonly code?: string;
  readonly serverId?: string;
  readonly userMessage: string;

  constructor(params: {
    requestId: string;
    error: string;
    requestType?: string;
    code?: string;
    serverId?: string;
  }) {
    const parts = [params.error];
    if (params.requestType) parts.push(`requestType=${params.requestType}`);
    if (params.code) parts.push(`code=${params.code}`);
    super(parts.join(" "));
    this.name = "DaemonRpcError";
    this.requestId = params.requestId;
    this.requestType = params.requestType;
    this.code = params.code;
    this.serverId = params.serverId;
    this.userMessage = params.error;
  }
}

class DaemonProtocolError extends Error {
  readonly requestId: string;
  readonly responseType?: string;
  readonly code = "invalid_response";

  constructor(identity: CorrelatedResponseIdentity) {
    const responseLabel = identity.responseType ?? "unknown response";
    super(`Response validation failed for ${responseLabel}`);
    this.name = "DaemonProtocolError";
    this.requestId = identity.requestId;
    this.responseType = identity.responseType;
  }
}

interface ReconnectCause {
  failure?: Error;
  reason?: string;
  /** Fixed text for the transition log when `reason` is the transport's own and can name the host. */
  logReason?: string;
  event?: string;
  reasonCode?: string;
}

class PingTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Ping timed out (${timeoutMs}ms)`);
    this.name = "PingTimeoutError";
  }
}

function toTimeoutError(error: unknown, label: string, timeoutMs: number): Error {
  if (error instanceof PingTimeoutError) {
    return new Error(`${label} timed out (${timeoutMs}ms)`);
  }
  return error instanceof Error ? error : new Error(String(error));
}

const DEFAULT_RECONNECT_BASE_DELAY_MS = 1500;

const DEFAULT_RECONNECT_MAX_DELAY_MS = 30000;
// Most drops are a daemon restart or a short network gap, so the first two minutes away redial on a
// fixed ladder. A refused dial costs a SYN and a reset; a black-holed one waits out its connect
// deadline first. After that, the doubling below takes over, at its cap by then.
const RECONNECT_LADDER_MS = [250, 500, 1000, 1500];
const RECONNECT_LADDER_WINDOW_MS = 120_000;
const DEFAULT_SESSION_RPC_TIMEOUT_MS = 60_000;

const PUSH_TOKEN_REVOCATION_TIMEOUT_MS = 2_000;

const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
export function foregroundConnectRetryDelayMs(random = Math.random()): number {
  return Math.floor(random * 250);
}
// A flapping peer can finish hello without becoming usable. Keep widening its retries until it
// has received sustained traffic; otherwise even a half-open socket resets the fastest retry loop.
const RECONNECT_STABLE_MS = 30_000;

const DEFAULT_LIVENESS_TIMEOUT_MS = 5000;

const LIVENESS_HEARTBEAT_INTERVAL_MS = 10_000;

const LIVENESS_HEARTBEAT_TIMEOUT_MS = 15_000;

const LIVENESS_FAILURE_RECONNECT_THRESHOLD = 2;
// Foreground can precede network/VPN path recovery. Keep the admitted stream through a fresh
// verification window rather than spending that gap failing new handshakes for every host.
const RESUME_VERIFICATION_TIMEOUT_MS = 10_000;
// The daemon reaps application leases at 45 s on a 10 s sweep. Past this margin the old
// stream cannot be retained, even if the OS has not delivered its close to the app.
const RESUME_REPLACE_SILENCE_MS = 60_000;

const SUSPEND_DETECTION_THRESHOLD_MS = 5_000;
// Admitted on a backup route, check the primary after these delays, then every five minutes.
const PRIMARY_ROUTE_CHECK_DELAYS_MS = [30_000, 60_000, 120_000, 300_000];
// A check that opened the primary holds it this long, waiting for the client to go quiet.
const PRIMARY_ROUTE_QUIET_WAIT_MS = 10_000;
const PRIMARY_ROUTE_QUIET_POLL_MS = 250;

const DEFAULT_SEND_QUEUE_TIMEOUT_MS = DEFAULT_SESSION_RPC_TIMEOUT_MS;

function resolveRoutes(config: DaemonClientConfig): DaemonRoute[] {
  if (config.routes !== undefined && config.url !== undefined)
    throw new Error("Daemon client takes url or routes, not both");
  const routes =
    config.routes ?? (config.url === undefined ? [] : [{ id: DEFAULT_ROUTE_ID, url: config.url }]);
  if (routes.length === 0) throw new Error("Daemon client requires a url or at least one route");
  const ids = new Set<string>();
  for (const route of routes) {
    if (!route.id || ids.has(route.id))
      throw new Error("Daemon client routes need unique, non-empty IDs");
    ids.add(route.id);
  }
  return [...routes];
}

function normalizeClientId(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function assertTransportFrameFits(frame: string | Uint8Array | ArrayBuffer, limit: number): void {
  if (typeof frame !== "string") {
    if (frame.byteLength > limit) throw new DaemonMessageTooLargeError(frame.byteLength, limit);
    return;
  }
  // UTF-8 needs at most three bytes per UTF-16 unit, so only a string near the limit is measured.
  if (frame.length * 3 <= limit) return;
  const size = new TextEncoder().encode(frame).byteLength;
  if (size > limit) throw new DaemonMessageTooLargeError(size, limit);
}

function hashForLog(value: string): string {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }
  return `h_${Math.abs(hash).toString(16)}`;
}

function toReasonCode(reason: string | null | undefined): string | null {
  if (!reason) {
    return null;
  }
  const normalized = reason.toLowerCase();
  if (normalized.includes("timed out")) {
    return "connect_timeout";
  }
  if (normalized.includes("disposed")) {
    return "disposed";
  }
  if (normalized.includes("client closed")) {
    return "client_closed";
  }
  if (normalized.includes("transport")) {
    return "transport_error";
  }
  if (normalized.includes("failed to connect")) {
    return "connect_failed";
  }
  return "unknown";
}

function answeredUpstream(message: SessionOutboundMessage): "opencode" | null {
  return message.type === "opencode.call.response" &&
    message.payload.error === null &&
    message.payload.status > 0
    ? "opencode"
    : null;
}

interface PendingSend {
  send: () => void | Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  timeoutHandle: ReturnType<typeof setTimeout>;
}

interface PingProbe {
  promise: Promise<number>;
  resolve: (value: number) => void;
  reject: (error: Error) => void;
  timeoutHandle: ReturnType<typeof setTimeout>;
  startedAt: number;
  // Wall-clock deadline of `timeoutHandle`, for suspend detection.
  dueAt: number;
  receivedActivity: boolean;
}

export class DaemonClient {
  /** Native OpenCode calls and events through this daemon. */
  readonly opencode = new OpenCodeTunnel(this, async (message) =>
    this.sendSessionMessageOrThrow(message),
  );
  /** The connection's one `daemon.clients` subscription and how many callers hold it. */
  private connectedClients: { subscription: ConnectedClientsSubscription; holders: number } | null =
    null;
  private readonly owned = new OwnedSubscriptions({
    release: async (subscriptionId) => {
      if (!this.isConnected) return;
      const transport = this.transport;
      try {
        await this.call({ type: "subscription.release.request", subscriptionId });
      } catch (error) {
        // close() and reconnects reject in-flight requests after dropping the transport. That
        // failure says nothing about a live connection, and rethrowing it would abort close()
        // midway and publish a false transport drop.
        if (this.transport !== transport) return;
        this.disposeTransport(1001, "Subscription release failed");
        this.scheduleReconnect({ reason: "Subscription release failed" });
        throw error;
      }
    },
    failed: (error) => {
      this.logger.error({ err: error, requestKind: "subscription" }, "Subscription failed");
    },
  });
  private transport: DaemonTransport | null = null;
  private helloAuth: HelloAuth;
  private transportCleanup: Array<() => void> = [];
  private rawMessageListeners: Set<(message: SessionOutboundMessage) => void> = new Set();
  private messageHandlers: Map<
    SessionOutboundMessage["type"],
    Set<(message: SessionOutboundMessage) => void>
  > = new Map();
  private readonly waiters = new MessageWaiters({
    timeoutError: (message) =>
      new DaemonConnectionError(message, "DAEMON_REQUEST_TIMEOUT", {
        serverId: this.destinationServerId,
      }),
    asConnectionLost: (lostError: Error) =>
      lostError instanceof DaemonConnectionError
        ? new DaemonConnectionError(lostError.message, lostError.code, {
            serverId: lostError.serverId,
            outcome: "unknown",
            cause: lostError.cause instanceof Error ? lostError.cause : undefined,
          })
        : lostError,
  });
  private connectionListeners: Set<(status: ConnectionState) => void> = new Set();
  private readonly heartbeatTicks = new Map<
    () => void,
    { intervalMs: number; timer: ReturnType<typeof setTimeout> | undefined }
  >();
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private connectTimeout: ReturnType<typeof setTimeout> | null = null;
  private connectionAttempt: ConnectionAttempt | null = null;
  private retryScheduledAt: number | null = null;
  private implicitWake: object = {};
  private lastWake: object | undefined;
  private lastQuickRetryWake: object | undefined;
  private readonly retryInterrupts = new RetryInterruptGate(perfNow);
  private pendingQuickWake: object | undefined;
  private pendingGenericTransportErrorTimeout: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private connectedAt: number | null = null;
  private lastTransportActivityAt: number | null = null;
  private offlineSince: number | null = null;
  private reconnectDelayMs = DEFAULT_RECONNECT_BASE_DELAY_MS;
  private shouldReconnect = true;
  private connectPromise: Promise<void> | null = null;
  private connectResolve: (() => void) | null = null;
  private connectReject: ((error: Error) => void) | null = null;
  private lastErrorValue: string | null = null;
  private destinationServerId: string | undefined;
  private connectionFailure: Error | undefined;
  private authFailureReasonValue: DaemonAuthFailureReason | null = null;
  private incompatibleProtocolValue = false;
  /** The daemon a saved host's client must reach; see `expectServerId`. */
  private expectedServerId: string | undefined;
  private serverMismatchValue = false;
  private helloSent = false;
  /**
   * A compressed frame failed to read. Later sockets ask for plain text, so a bug that repeats on
   * either side can't drop every socket.
   */
  private textFramesFailed = false;
  private lastCloseCodeValue: number | null = null;
  private readonly drainingWrites = new Map<DaemonTransport, number>();
  private connectionState: ConnectionState = { status: "idle" };

  private readonly fileReads = new BinaryFileReads({
    complete: (response) => this.handleSessionMessage(response),
    fail: (requestId, error) => this.waiters.failForRequestId(requestId, error),
  });
  private logger: Logger;
  private pendingSendQueue: PendingSend[] = [];
  private readonly logServerId: string | null;
  private readonly logClientIdHash: string;
  private lastServerInfoMessage: ServerInfoStatusPayload | null = null;
  private pingProbe: PingProbe | null = null;
  private resumeVerificationPending = false;
  private connectionVerification: {
    transport: DaemonTransport;
    dueAt: number;
    resume: boolean;
    wake?: object;
    reason: ConnectionAttemptReason;
  } | null = null;
  private verifyAfterSuspension = false;
  private livenessHeartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private consecutiveLivenessFailures = 0;
  private inboundFrameCount = 0;
  private suspendDetectionSince: number | null = 0;
  private readonly routes: readonly DaemonRoute[];
  /** The race of the attempt in progress, until a route opens or every route fails. */
  private routeDial: RouteDial | null = null;
  /** The route `transport` runs on. */
  private transportRoute: RouteEntry | null = null;
  private primaryCheck: PrimaryRouteCheck | null = null;
  private primaryCheckStep = 0;
  private routeChecksPaused = false;
  constructor(private config: DaemonClientConfig) {
    this.logger = config.logger ?? consoleLogger;
    this.routes = resolveRoutes(config);
    let parsedUrlForLog: URL | null = null;
    try {
      parsedUrlForLog = new URL(this.routes[0].url);
    } catch {
      parsedUrlForLog = null;
    }
    // A routes client's logs name routes by ID only; its addresses and headers stay out.
    this.logServerId = config.url === undefined ? null : (parsedUrlForLog?.host ?? null);
    const resolvedClientId = normalizeClientId(this.config.clientId);
    if (!resolvedClientId) {
      throw new Error("Daemon client requires a non-empty clientId");
    }
    this.config.clientId = resolvedClientId;
    this.logClientIdHash = hashForLog(resolvedClientId);
  }
  async connect(reason: ConnectionAttemptReason = "launch", wake?: object): Promise<void> {
    if (this.connectionState.status === "disposed") {
      throw new Error("Daemon client is disposed");
    }
    if (this.connectionState.status === "connected") {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.shouldReconnect = true;
    const promise = new Promise<void>((resolve, reject) => {
      this.connectResolve = resolve;
      this.connectReject = reject;
    });
    this.connectPromise = promise;
    void this.attemptConnect(reason, wake);
    return promise;
  }

  private async attemptConnect(trigger: ConnectionAttemptReason, wake?: object): Promise<void> {
    if (this.connectionState.status === "disposed") {
      this.rejectConnect(new Error("Daemon client is disposed"));
      return;
    }
    if (!this.shouldReconnect) {
      this.rejectConnect(new Error("Daemon client is closed"));
      return;
    }

    if (this.connectionAttempt) return;
    this.retryInterrupts.cancelDeferred();
    // This attempt supersedes any retry the last disconnect scheduled. Left
    // armed, that retry would tear down the connection this attempt opens.
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    this.disposeTransport();
    const startedAt = perfNow();
    this.pendingQuickWake = undefined;
    const attempt: ConnectionAttempt = {
      reason: trigger,
      startedAt,
      openedAt: null,
      backoffMs:
        this.retryScheduledAt === null ? 0 : Math.max(0, startedAt - this.retryScheduledAt),
      wake,
      wallStartedAt: Date.now(),
      routes: this.unstartedRoutes(),
      routeId: null,
    };
    this.retryScheduledAt = null;
    this.connectionAttempt = attempt;
    if (wake) this.lastWake = wake;
    this.logger.debug(
      { id: attempt, reason: trigger, backoffMs: attempt.backoffMs },
      "DaemonClientAttemptStarted",
    );
    this.lastCloseCodeValue = null;
    // Covers credential resolution. Each route's open deadline starts with that route.
    this.armConnectDeadline(attempt, this.config.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS);

    try {
      const resolution = resolveConnectionAuth(this.config);
      const selected = resolution instanceof Promise ? await resolution : resolution;
      if (!this.shouldReconnect || this.connectionAttempt !== attempt) return;
      this.helloAuth = selected;
      this.lastServerInfoMessage = null;
      this.authFailureReasonValue = null;
      this.incompatibleProtocolValue = false;
      this.helloSent = false;
      this.resetConnectTimeout();
      this.raceRoutes(
        attempt,
        this.routes.map((route, index) => ({ route, index })),
      );
      // Every route can fail synchronously, as when no transport can be built.
      if (this.connectionAttempt !== attempt) return;

      this.updateConnectionState(
        { status: "connecting", attempt: this.reconnectAttempt, reason: trigger },
        { event: "CONNECT_REQUEST" },
      );
    } catch (error) {
      if (this.connectionAttempt !== attempt) return;
      this.resetConnectTimeout();
      const message = error instanceof Error ? error.message : "Failed to connect";
      this.lastErrorValue = message;
      this.scheduleReconnect({
        reason: message,
        event: "CONNECT_FAILED",
        reasonCode: "connect_failed",
      });
      this.rejectConnect(error instanceof Error ? error : new Error(message));
    }
  }
  private createRouteTransport(route: DaemonRoute): DaemonTransport {
    const factory =
      this.config.transportFactoryForRoute?.(route) ??
      this.config.transportFactory ??
      createWebSocketTransportFactory(this.config.webSocketFactory ?? defaultWebSocketFactory);
    return routeTransport(route, factory);
  }
  /** Races `entries`; the winner says hello and failing every route fails the attempt. */
  private raceRoutes(attempt: ConnectionAttempt, entries: RouteEntry[]): void {
    const details = new Map<number, RouteFailureDetail>();
    const dial: RouteDial = new RouteDial(
      entries.map((entry) => entry.route),
      {
        createTransport: (route) => this.createRouteTransport(route),
        openTimeoutMs: this.config.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
        staggerMs: this.config.routeStaggerMs ?? ROUTE_STAGGER_MS,
        originMs: attempt.startedAt,
      },
      {
        routeFailed: (failure, detail) => {
          if (this.routeDial !== dial) return;
          details.set(failure.index, detail);
          this.recordRouteEvidence(attempt, entries, dial);
          this.noteRouteFailure(failure, detail);
        },
        open: (win) => {
          if (this.routeDial !== dial || this.connectionAttempt !== attempt) {
            win.transport.close(1000, "Connection attempt ended");
            return;
          }
          this.routeDial = null;
          this.recordRouteEvidence(attempt, entries, dial);
          const entry = entries[win.index];
          if (entry) this.adoptTransport(attempt, win.transport, entry, win.openMs);
        },
        failed: (failures) => {
          if (this.routeDial !== dial) return;
          this.routeDial = null;
          this.recordRouteEvidence(attempt, entries, dial);
          this.failRouteAttempt(attempt, failures, details);
        },
      },
    );
    this.routeDial = dial;
    dial.start();
  }
  private recordRouteEvidence(
    attempt: ConnectionAttempt,
    entries: RouteEntry[],
    dial: RouteDial,
  ): void {
    for (const evidence of dial.evidence()) {
      const entry = entries[evidence.index];
      if (entry) attempt.routes[entry.index] = { ...evidence, index: entry.index };
    }
  }
  private noteRouteFailure(failure: RouteFailure, detail: RouteFailureDetail): void {
    if (failure.kind === "close") {
      const event = detail.event;
      const code = event && typeof event === "object" && "code" in event ? event.code : undefined;
      if (typeof code === "number") this.lastCloseCodeValue = code;
    }
  }
  /** A `url` client reports the transport's own failure text, as it did before routes. */
  private get reportsTransportText(): boolean {
    return this.config.url !== undefined;
  }
  /**
   * Every route failed. One the user must act on, such as a pinned key the daemon does not hold,
   * speaks for the attempt over network failures and timeouts; otherwise the last failure does.
   */
  private failRouteAttempt(
    attempt: ConnectionAttempt,
    failures: RouteFailure[],
    details: ReadonlyMap<number, RouteFailureDetail>,
  ): void {
    if (this.connectionAttempt !== attempt) return;
    this.resetConnectTimeout();
    if (attempt.mismatch !== undefined) {
      this.failServerMismatch(attempt.mismatch);
      return;
    }
    const chosen = pickRouteFailure(failures);
    if (!chosen) return;
    const detail = details.get(chosen.index);
    const own = this.reportsTransportText;
    const reason = own ? (detail?.reason ?? chosen.reason) : chosen.reason;
    let failure: Error | undefined;
    if (!own) failure = new RouteDialError(chosen.code, [...attempt.routes]);
    else if (detail?.event instanceof Error) failure = detail.event;
    this.lastErrorValue = reason;
    const cause = { reason, logReason: chosen.reason, failure };
    switch (chosen.kind) {
      case "connect_failed":
        this.scheduleReconnect({ ...cause, event: "CONNECT_FAILED", reasonCode: "connect_failed" });
        this.rejectConnect(failure ?? new Error(reason));
        return;
      case "timeout":
        this.scheduleReconnect({
          ...cause,
          event: "CONNECT_TIMEOUT",
          reasonCode: "connect_timeout",
        });
        return;
      case "close":
        this.scheduleReconnect({
          ...cause,
          event: "TRANSPORT_CLOSE",
          reasonCode: "transport_closed",
        });
        return;
      case "error":
        this.scheduleReconnect({
          ...cause,
          event: "TRANSPORT_ERROR",
          reasonCode: "transport_error",
        });
    }
  }
  /**
   * The route this attempt said hello on failed before admission. While the attempt has routes it
   * has not tried, that route alone fails and the rest race at once, with no disconnect and no
   * backoff. An auth or protocol refusal speaks for the daemon on every route and ends the attempt.
   * Returns false when the attempt must fail.
   */
  private failAdoptedRoute(
    failure: string,
    close: { code: number; reason: string },
    outcome: RouteOutcome = "failed",
  ): boolean {
    const attempt = this.connectionAttempt;
    const entry = this.transportRoute;
    if (
      !attempt ||
      !entry ||
      attempt.routeId !== entry.route.id ||
      this.connectionState.status !== "connecting"
    )
      return false;
    const evidence = attempt.routes[entry.index];
    if (evidence) attempt.routes[entry.index] = { ...evidence, outcome, failure };
    if (this.authFailureReasonValue || this.incompatibleProtocolValue) return false;
    const remaining = this.routes
      .map((route, index) => ({ route, index }))
      .filter(({ index }) => {
        const state = attempt.routes[index]?.outcome;
        return state === "superseded" || state === "not_started";
      });
    if (remaining.length === 0) return false;
    this.logger.info(
      { clientIdHash: this.logClientIdHash, routeId: entry.route.id, failure },
      "A route failed before admission; trying the remaining routes",
    );
    this.disposeTransport(close.code, close.reason);
    attempt.routeId = null;
    attempt.openedAt = null;
    this.helloSent = false;
    this.lastServerInfoMessage = null;
    this.raceRoutes(attempt, remaining);
    return true;
  }
  /** The attempt failed after its last route opened: its evidence speaks for it. */
  private adoptedRouteFailure(attempt: ConnectionAttempt | null, code: string): RouteDialError {
    const routes = [...(attempt?.routes ?? [])];
    const actionable = routes.find((entry) => isActionableRouteFailure(entry.failure));
    return new RouteDialError(actionable?.failure ?? code, routes);
  }
  /** The open route this attempt says hello on, after a route race or a switch to the primary. */
  private adoptTransport(
    attempt: ConnectionAttempt,
    transport: DaemonTransport,
    entry: RouteEntry,
    routeOpenMs: number,
  ): void {
    this.transport = transport;
    this.transportRoute = entry;
    attempt.routeId = entry.route.id;
    // A socket can report one failure twice: as a described error and then as a close.
    // One failed socket is one retry; a second report would advance the backoff again.
    let failureReported = false;
    const reportFailure = (input: ReconnectCause, routeFailure: string): void => {
      if (failureReported || this.transport !== transport) return;
      failureReported = true;
      if (this.connectionState.status === "connected") {
        if (this.adoptHeldPrimary(input)) return;
      } else if (this.failAdoptedRoute(routeFailure, { code: 1001, reason: "Reconnecting" }))
        return;
      const verification = this.connectionVerification;
      const foreground = verification?.transport === transport && verification.resume;
      this.scheduleReconnect(input);
      if (foreground && this.reconnectTimeout)
        this.connectOfflineSocket(verification.reason, verification.wake ?? this.implicitWake);
    };
    /**
     * Before admission this is a route failure: a routes client reports only fixed text, and the
     * transition log never carries the transport's own. Afterwards the daemon's close text stays.
     */
    const failureCause = (
      kind: "close" | "error",
      event: unknown,
      own: string,
    ): { cause: Omit<ReconnectCause, "event" | "reasonCode">; code: string } => {
      const fixed = describeRouteFailure(kind, event, own);
      const admitted = this.connectionState.status === "connected";
      if (this.authFailureReasonValue || admitted)
        return {
          cause: { reason: own, failure: event instanceof Error ? event : undefined },
          code: fixed.code,
        };
      if (this.reportsTransportText)
        return {
          cause: {
            reason: own,
            logReason: fixed.reason,
            failure: event instanceof Error ? event : undefined,
          },
          code: fixed.code,
        };
      return {
        cause: {
          reason: fixed.reason,
          failure: this.adoptedRouteFailure(this.connectionAttempt, fixed.code),
        },
        code: fixed.code,
      };
    };
    // Each socket's compressed frames build on that socket's own window.
    const textReader = this.textFramesFailed ? undefined : this.config.createTextFrameReader?.();
    // A frame whose text comes later holds the frames and events behind it, so they keep the
    // daemon's order.
    let inbound: Promise<void> | undefined;
    const hold = (pending: Promise<void> | undefined): void => {
      if (!pending) return;
      const release = () => {
        if (inbound === held) inbound = undefined;
      };
      // A handler that throws must not stall the frames queued behind it.
      const held: Promise<void> = pending.then(release, (error: unknown) => {
        release();
        this.logger.warn({ err: String(error) }, "DaemonClientInboundFrameFailed");
      });
      inbound = held;
    };
    const afterInbound =
      <T>(handle: (event: T) => void) =>
      (event: T): void => {
        if (inbound) hold(inbound.then(() => handle(event)));
        else handle(event);
      };
    this.transportCleanup = [
      transport.onClose(
        afterInbound((event) => {
          if (this.transport !== transport) return;
          if (
            event &&
            typeof event === "object" &&
            "code" in event &&
            typeof event.code === "number"
          ) {
            this.lastCloseCodeValue = event.code;
          }
          this.resetConnectTimeout();
          if (this.pendingGenericTransportErrorTimeout) {
            clearTimeout(this.pendingGenericTransportErrorTimeout);
            this.pendingGenericTransportErrorTimeout = null;
          }
          const own = this.authFailureReasonValue
            ? new DaemonAuthenticationError(this.authFailureReasonValue).message
            : describeTransportClose(event);
          const { cause, code } = failureCause("close", event, own);
          if (cause.reason) {
            this.lastErrorValue = cause.reason;
          }
          reportFailure(
            { ...cause, event: "TRANSPORT_CLOSE", reasonCode: "transport_closed" },
            code,
          );
        }),
      ),
      transport.onError(
        afterInbound((event) => {
          if (this.transport !== transport) return;
          this.resetConnectTimeout();
          const own = describeTransportError(event);
          const isGeneric = own === "Transport error";
          // Browser WebSocket.onerror often provides no useful details and is followed
          // by a close event (often with code 1006). Prefer surfacing the close details
          // instead of immediately disconnecting with a generic "Transport error".
          if (isGeneric) {
            this.lastErrorValue ??= own;
            if (!this.pendingGenericTransportErrorTimeout) {
              this.pendingGenericTransportErrorTimeout = setTimeout(() => {
                this.pendingGenericTransportErrorTimeout = null;
                if (
                  this.connectionState.status === "connected" ||
                  this.connectionState.status === "connecting"
                ) {
                  const { cause, code } = failureCause("error", event, own);
                  this.lastErrorValue = cause.reason ?? own;
                  reportFailure(
                    { ...cause, event: "TRANSPORT_ERROR", reasonCode: "transport_error" },
                    code,
                  );
                }
              }, 250);
            }
            return;
          }

          if (this.pendingGenericTransportErrorTimeout) {
            clearTimeout(this.pendingGenericTransportErrorTimeout);
            this.pendingGenericTransportErrorTimeout = null;
          }
          const { cause, code } = failureCause("error", event, own);
          this.lastErrorValue = cause.reason ?? own;
          reportFailure(
            { ...cause, event: "TRANSPORT_ERROR", reasonCode: "transport_error" },
            code,
          );
        }),
      ),
      transport.onMessage((data) => {
        if (this.transport !== transport) return;
        this.recordTransportActivity();
        if (inbound)
          hold(
            inbound.then(() =>
              this.transport === transport
                ? this.handleTransportMessage(data, textReader)
                : undefined,
            ),
          );
        else hold(this.handleTransportMessage(data, textReader));
      }),
    ];
    attempt.openedAt = perfNow();
    if (this.config.helloTimeoutMs !== undefined)
      this.armConnectDeadline(attempt, this.config.helloTimeoutMs, true);
    // Without its own hello deadline, hello spends what is left of the route's open deadline.
    else
      this.armConnectDeadline(
        attempt,
        (this.config.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS) - routeOpenMs,
      );
    this.logger.debug(
      {
        id: attempt,
        openMs: attempt.openedAt - attempt.startedAt,
        routeId: entry.route.id,
      },
      "DaemonClientAttemptOpened",
    );
    if (this.pendingGenericTransportErrorTimeout) {
      clearTimeout(this.pendingGenericTransportErrorTimeout);
      this.pendingGenericTransportErrorTimeout = null;
    }
    this.lastErrorValue = null;
    void this.sendHelloMessage();
  }
  private armConnectDeadline(attempt: ConnectionAttempt, ms: number, hello = false): void {
    this.resetConnectTimeout();
    this.connectTimeout = setTimeout(
      () => {
        if (this.connectionAttempt !== attempt) return;
        const reason = hello ? "Hello timed out" : "Connection timed out";
        // A route that opened but was never admitted fails alone while others remain.
        if (
          attempt.openedAt !== null &&
          this.failAdoptedRoute("hello_timeout", { code: 1001, reason }, "timeout")
        )
          return;
        this.lastErrorValue = reason;
        this.disposeTransport(1001, reason);
        this.scheduleReconnect({
          reason,
          event: "CONNECT_TIMEOUT",
          reasonCode: hello ? "hello_timeout" : "connect_timeout",
        });
      },
      Math.max(1, ms),
    );
  }
  private finishConnectionAttempt(
    outcome: "online" | "failed" | "superseded" | "cancelled",
    failure?: string,
  ): void {
    const attempt = this.connectionAttempt;
    if (!attempt) return;
    this.connectionAttempt = null;
    if (outcome === "online") this.lastWake = undefined;
    const elapsed = Math.max(0, perfNow() - attempt.startedAt);
    if (hasTimingClockGap(Date.now() - attempt.wallStartedAt, elapsed)) return;
    const openMs =
      attempt.openedAt === null ? null : Math.max(0, attempt.openedAt - attempt.startedAt);
    this.logger.debug(
      {
        id: attempt,
        reason: attempt.reason,
        outcome,
        elapsedMs: elapsed,
        openMs,
        helloMs: openMs === null ? null : Math.max(0, elapsed - openMs),
        backoffMs: attempt.backoffMs,
        failure,
        closeCode: this.lastCloseCodeValue,
        routeId: attempt.routeId,
        routes: attempt.routes,
      },
      "DaemonClientAttempt",
    );
  }
  private resolveConnect(): void {
    if (this.connectResolve) {
      this.connectResolve();
    }
    this.connectPromise = null;
    this.connectResolve = null;
    this.connectReject = null;
  }
  private rejectConnect(error: Error): void {
    if (this.connectReject) {
      this.connectReject(error);
    }
    this.connectPromise = null;
    this.connectResolve = null;
    this.connectReject = null;
  }
  async close(): Promise<void> {
    if (this.connectionState.status === "disposed") {
      return;
    }
    this.shouldReconnect = false;
    this.retryInterrupts.cancelDeferred();
    this.finishConnectionAttempt("cancelled");
    this.opencode.dispose();
    this.rejectConnect(new DaemonClientClosedError());
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    this.resetConnectTimeout();
    this.disposeTransport(1000, "Client closed");

    this.waiters.clear(new DaemonClientClosedError());
    await this.owned.close();

    this.rejectPendingSendQueue(new DaemonClientClosedError());
    this.rejectPingProbe(new DaemonClientClosedError());
    this.lastServerInfoMessage = null;
    this.updateConnectionState(
      { status: "disposed" },
      { event: "DISPOSE", reason: "Client closed", reasonCode: "disposed" },
    );
  }
  ensureConnected(options?: {
    verify?: boolean;
    restartBackoff?: boolean;
    resume?: boolean;
    reason?: ConnectionAttemptReason;
    wake?: object;
    target?: string;
  }): void {
    if (this.connectionState.status === "disposed") return;
    const wake =
      options?.resume || options?.restartBackoff ? (options.wake ?? this.implicitWake) : undefined;
    const reason = options?.reason ?? (options?.resume ? "foreground" : "retry");
    this.shouldReconnect = true;
    if (this.connectionState.status === "connected") {
      if (options?.resume) this.resumeConnectedSocket(reason, wake);
      else if (options?.verify) this.verifyConnection();
      return;
    }
    this.connectOfflineSocket(reason, wake, options?.target);
  }

  private resumeConnectedSocket(reason: ConnectionAttemptReason, wake?: object): void {
    if (
      this.config.reconnect?.enabled !== false &&
      this.lastTransportActivityAt !== null &&
      Date.now() - this.lastTransportActivityAt >= RESUME_REPLACE_SILENCE_MS
    )
      this.reconnectAfterSuspension(undefined, reason, wake);
    else this.verifyConnection(true, reason, wake);
  }

  private connectOfflineSocket(
    reason: ConnectionAttemptReason,
    wake?: object,
    target?: string,
  ): void {
    const pending = this.connectionAttempt;
    const interrupt = wake !== undefined && (reason === "focus" || reason === "host_open");
    const sameWake = wake !== undefined && this.lastWake === wake;
    if (pending && (sameWake || !wake || reason === "host_open")) return;
    if (sameWake && this.reconnectTimeout && (!interrupt || this.pendingQuickWake)) return;
    if (
      !this.retryInterrupts.accept(reason, wake, target, () => {
        this.ensureConnected({ restartBackoff: true, reason, wake, target });
      })
    )
      return;
    if (pending) this.finishConnectionAttempt("superseded");
    if (wake && !interrupt) {
      this.reconnectAttempt = 0;
      this.offlineSince = null;
      this.retryScheduledAt = null;
    }
    // A focus/host-open can skip the ordinary delay, but only the first dial of a wake gets
    // its quick retry. Neither interrupt discards failures already accumulated in the ladder.
    const attemptWake = interrupt && sameWake ? undefined : wake;
    if (this.connectPromise) {
      void this.attemptConnect(reason, attemptWake);
      return;
    }
    void this.connect(reason, attemptWake).catch((error: unknown) =>
      this.logger.debug({ err: error }, "Connection attempt ended"),
    );
  }
  private verifyConnection(
    resume = false,
    reason: ConnectionAttemptReason = "foreground",
    wake?: object,
  ): void {
    const transport = this.transport;
    const previous = this.connectionVerification;
    if (
      !transport ||
      (previous?.transport === transport &&
        Date.now() < previous.dueAt &&
        (!resume || (previous.resume && previous.wake === wake)))
    )
      return;
    const timeoutMs = resume ? RESUME_VERIFICATION_TIMEOUT_MS : 3_000;
    const verification = { transport, dueAt: Date.now() + timeoutMs, resume, wake, reason };
    this.connectionVerification = verification;
    this.reportResumeVerification(resume);
    if (resume) {
      // Deadlines that spanned suspension measured sleep, not foreground network health.
      this.stopLivenessHeartbeat();
      this.rejectPingProbe(new Error("Heartbeat superseded by foreground verification"));
      this.consecutiveLivenessFailures = 0;
    }
    const inboundFrames = this.inboundFrameCount;
    // A session probe has its own deadline, independent of a heartbeat that the OS
    // may have suspended. A successful response also proves the session can serve RPCs.
    void this.ping({ timeoutMs })
      .then(() => {
        if (resume && this.connectionVerification === verification && this.transport === transport)
          return this.reconnectIfSuspended(verification.dueAt);
        return false;
      })
      .catch((error: unknown) => {
        if (
          this.connectionVerification !== verification ||
          this.transport !== transport ||
          this.connectionState.status !== "connected"
        )
          return;
        if (resume && this.reconnectIfSuspended(verification.dueAt)) return;
        // Frames that arrived meanwhile prove the socket is alive, with the pong queued behind
        // them, for example during a download. The heartbeat keeps watching it.
        if (this.inboundFrameCount !== inboundFrames) return;
        this.disposeTransport(1001, "Connection verification failed");
        this.scheduleReconnect({
          reason: error instanceof Error ? error.message : String(error),
          event: "CONNECTION_VERIFICATION_FAILED",
          reasonCode: "liveness_timeout",
        });
        this.ensureConnected({ restartBackoff: resume, wake, reason });
      })
      .finally(() => {
        if (this.connectionVerification !== verification) return;
        this.connectionVerification = null;
        if (resume) this.reportResumeVerification(false);
        if (resume && this.transport === transport) this.scheduleNextLivenessHeartbeat();
      });
  }
  private reportResumeVerification(pending: boolean): void {
    if (this.resumeVerificationPending === pending) return;
    this.resumeVerificationPending = pending;
    this.logger.debug({ pending }, "DaemonClientResumeVerification");
  }
  private recordTransportActivity(): void {
    const now = Date.now();
    if (this.connectedAt !== null && this.lastTransportActivityAt !== null) {
      // A half-open socket can take longer than the stable window to fail liveness. Only
      // received traffic proves recovery; a buffered frame after a long sleep starts over.
      if (now - this.lastTransportActivityAt > RECONNECT_STABLE_MS) this.connectedAt = now;
      if (now - this.connectedAt >= RECONNECT_STABLE_MS) {
        this.reconnectAttempt = 0;
        this.offlineSince = null;
        this.connectedAt = null;
      }
    }
    this.lastTransportActivityAt = now;
    this.consecutiveLivenessFailures = 0;
    if (this.pingProbe) this.pingProbe.receivedActivity = true;
  }
  getConnectionState(): ConnectionState {
    return this.connectionState;
  }
  subscribeConnectionStatus(listener: (status: ConnectionState) => void): () => void {
    this.connectionListeners.add(listener);
    listener(this.connectionState);
    return () => {
      this.connectionListeners.delete(listener);
    };
  }
  subscribeHeartbeatTick(listener: () => void, intervalMs: number): () => void {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new RangeError("Heartbeat interval must be positive and finite");
    }
    clearTimeout(this.heartbeatTicks.get(listener)?.timer);
    const tick = { intervalMs, timer: undefined };
    this.heartbeatTicks.set(listener, tick);
    this.scheduleHeartbeatTick(listener);
    return () => {
      const registered = this.heartbeatTicks.get(listener);
      if (registered !== tick) return;
      clearTimeout(registered.timer);
      this.heartbeatTicks.delete(listener);
    };
  }
  get isConnected(): boolean {
    return this.connectionState.status === "connected";
  }
  get lastError(): string | null {
    return this.lastErrorValue;
  }
  get authFailureReason(): DaemonAuthFailureReason | null {
    return this.authFailureReasonValue;
  }
  /**
   * Binds the client to one daemon. A `server_info` naming another one, such as a different daemon
   * now listening at the same address, never reads Connected or receives queued sends: the socket
   * closes, `serverMismatch` is set and reconnecting continues. A reported ID is a consistency
   * check, not authentication.
   */
  expectServerId(serverId: string): void {
    this.expectedServerId = serverId;
  }
  get serverMismatch(): boolean {
    return this.serverMismatchValue;
  }
  get incompatibleProtocol(): boolean {
    return this.incompatibleProtocolValue;
  }
  get isAwaitingHello(): boolean {
    return this.helloSent && this.connectionState.status === "connecting";
  }
  get lastCloseCode(): number | null {
    return this.lastCloseCodeValue;
  }
  subscribeRawMessages(handler: (message: SessionOutboundMessage) => void): () => void {
    this.rawMessageListeners.add(handler);
    return () => {
      this.rawMessageListeners.delete(handler);
    };
  }
  on<TType extends SessionOutboundMessage["type"]>(
    type: TType,
    handler: (message: Extract<SessionOutboundMessage, { type: TType }>) => void,
  ): () => void;
  on(
    type: SessionOutboundMessage["type"],
    handler: (message: SessionOutboundMessage) => void,
  ): () => void {
    if (!this.messageHandlers.has(type)) {
      this.messageHandlers.set(type, new Set());
    }
    this.messageHandlers.get(type)!.add(handler);

    return () => {
      const handlers = this.messageHandlers.get(type);
      if (!handlers) {
        return;
      }
      handlers.delete(handler);
      if (handlers.size === 0) {
        this.messageHandlers.delete(type);
      }
    };
  }
  private sendJsonMessage(message: unknown, submitted?: () => void): Promise<void> {
    return this.sendTransportFrame(JSON.stringify(message), submitted);
  }
  private sendSessionPayload(payload: SessionInboundMessage): Promise<void> {
    return this.sendJsonMessage({ type: "session", message: payload }, () => {
      if (!("requestId" in payload) || typeof payload.requestId !== "string") return;
      this.waiters.markSubmitted(payload.requestId);
    });
  }
  private sendTransportFrame(
    frame: string | Uint8Array | ArrayBuffer,
    submitted?: () => void,
  ): Promise<void> {
    const transport = this.transport;
    if (!transport) {
      throw this.unavailableError();
    }
    // The daemon closes the connection on an oversized message, and creations resubmit on reconnect.
    assertTransportFrameFits(frame, MAX_WEBSOCKET_MESSAGE_BYTES);
    submitted?.();
    const write = transport.send(frame);
    if (!write) return Promise.resolve();
    this.drainingWrites.set(transport, (this.drainingWrites.get(transport) ?? 0) + 1);
    // A write that fails after admission closes the transport, and reconnect owns recovery.
    return write
      .catch((error: unknown) => {
        if (this.transport === transport) {
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "transport_write_timeout"
          ) {
            // A drain callback can also be overdue after local sleep. Keep the existing
            // suspension owner instead of reporting a network-write incident for that wake.
            const slept =
              "dueAt" in error &&
              typeof error.dueAt === "number" &&
              this.reconnectIfSuspended(error.dueAt);
            if (!slept) {
              // A graceful WebSocket close can itself wait behind the stuck bytes. End
              // admission now rather than waiting for its close event to reach us.
              this.disposeTransport(4003, "Transport write stalled");
              this.scheduleReconnect({
                reason: error.message,
                failure: error,
                event: "TRANSPORT_WRITE_TIMEOUT",
                reasonCode: "write_timeout",
              });
            }
          } else transport.close(4003, "Transport send failed");
        }
        throw error;
      })
      .finally(() => {
        const remaining = (this.drainingWrites.get(transport) ?? 1) - 1;
        if (remaining) this.drainingWrites.set(transport, remaining);
        else this.drainingWrites.delete(transport);
      });
  }
  private sendSessionMessage(message: SessionInboundMessage): void {
    if (!this.transport || this.connectionState.status !== "connected") {
      if (this.config.suppressSendErrors) {
        return;
      }
      throw new Error(`Transport not connected (status: ${this.connectionState.status})`);
    }
    const payload = SessionInboundMessageSchema.assert(message);
    try {
      // A write that fails after admission closes the transport, and reconnect owns recovery.
      void this.sendSessionPayload(payload).catch((error: unknown) => {
        if (!this.config.suppressSendErrors)
          this.logger.warn(
            { err: error, messageType: payload.type },
            "Session message send failed",
          );
      });
    } catch (error) {
      if (this.config.suppressSendErrors) {
        return;
      }
      throw error instanceof Error ? error : new Error(String(error));
    }
  }
  // The frames of a file a person attached: a send the socket refuses (its buffer is full) fails the upload,
  // where `suppressSendErrors` would drop the frame and leave the upload waiting for a reply that cannot come.
  private sendBinaryFrame(frame: Uint8Array): Promise<void> {
    if (!this.transport || this.connectionState.status !== "connected") {
      if (this.config.suppressSendErrors) {
        return Promise.resolve();
      }
      throw new Error(`Transport not connected (status: ${this.connectionState.status})`);
    }
    return this.sendTransportFrame(frame);
  }
  private sendSessionMessageOrThrow(message: SessionInboundMessage): Promise<void> {
    return this.sendWhenConnected(() => {
      const payload = SessionInboundMessageSchema.assert(message);
      return this.sendSessionPayload(payload);
    });
  }
  private whenConnected(): Promise<void> {
    return this.sendWhenConnected(() => undefined);
  }
  private sendWhenConnected(send: () => void | Promise<void>): Promise<void> {
    const status = this.connectionState.status;

    if (this.transport && status === "connected") {
      return Promise.resolve(send());
    }

    if (status === "connecting") {
      return new Promise((resolve, reject) => {
        const timeoutHandle = setTimeout(() => {
          const idx = this.pendingSendQueue.findIndex((p) => p.resolve === resolve);
          if (idx !== -1) {
            this.pendingSendQueue.splice(idx, 1);
          }
          reject(
            new DaemonConnectionError(
              "Timed out waiting for connection to send message",
              "DAEMON_REQUEST_TIMEOUT",
            ),
          );
        }, DEFAULT_SEND_QUEUE_TIMEOUT_MS);

        this.pendingSendQueue.push({ send, resolve, reject, timeoutHandle });
      });
    }

    return Promise.reject(this.unavailableError());
  }
  private flushPendingSendQueue(): void {
    const queue = this.pendingSendQueue;
    this.pendingSendQueue = [];

    for (const pending of queue) {
      clearTimeout(pending.timeoutHandle);
      try {
        if (this.transport && this.connectionState.status === "connected") {
          void Promise.resolve(pending.send()).then(pending.resolve, pending.reject);
        } else {
          pending.reject(new DaemonConnectionError("Connection lost before message could be sent"));
        }
      } catch (error) {
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }
  private rejectPendingSendQueue(error: Error): void {
    const queue = this.pendingSendQueue;
    this.pendingSendQueue = [];

    for (const pending of queue) {
      clearTimeout(pending.timeoutHandle);
      pending.reject(error);
    }
  }
  private async sendRequest<T>(params: {
    requestId: string;
    message: SessionInboundMessage;
    timeout?: number;
    select: (msg: SessionOutboundMessage) => T | null;
  }): Promise<T> {
    const timeout = params.timeout ?? DEFAULT_SESSION_RPC_TIMEOUT_MS;
    const { promise, cancel } = this.waiters.wait<RpcWaitResult<T>>(
      (msg) => {
        if (msg.type === "rpc_error" && msg.payload.requestId === params.requestId) {
          return {
            kind: "error",
            error: new DaemonRpcError({
              requestId: msg.payload.requestId,
              serverId: this.destinationServerId,
              error: msg.payload.error,
              requestType: msg.payload.requestType,
              code: msg.payload.code,
            }),
          };
        }
        const value = params.select(msg);
        if (value === null) {
          return null;
        }
        return { kind: "ok", value };
      },
      timeout,
      { requestId: params.requestId, requestType: params.message.type },
    );

    // The response deadline still applies while the transport waits for drain.
    void promise.catch(() => undefined);
    try {
      const sent = this.sendSessionMessageOrThrow(params.message);
      const result = await Promise.race([promise, sent.then(() => promise)]);
      if (result.kind === "error") throw result.error;
      return result.value;
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      cancel(err);
      throw err;
    }
  }
  private sendCorrelatedRequest<TResponseType extends CorrelatedResponseType>(params: {
    requestId: string;
    message: SessionInboundMessage;
    timeout?: number;
    responseType: TResponseType;
  }): Promise<CorrelatedResponsePayload<TResponseType>>;
  private sendCorrelatedRequest<TResponseType extends CorrelatedResponseType, TResult>(params: {
    requestId: string;
    message: SessionInboundMessage;
    timeout?: number;
    responseType: TResponseType;
    selectPayload: (payload: CorrelatedResponsePayload<TResponseType>) => TResult | null;
  }): Promise<TResult>;
  private async sendCorrelatedRequest<
    TResponseType extends CorrelatedResponseType,
    TResult,
  >(params: {
    requestId: string;
    message: SessionInboundMessage;
    timeout?: number;
    responseType: TResponseType;
    selectPayload?: (payload: CorrelatedResponsePayload<TResponseType>) => TResult | null;
  }): Promise<CorrelatedResponsePayload<TResponseType> | TResult> {
    return this.sendRequest({
      requestId: params.requestId,
      message: params.message,
      timeout: params.timeout,
      select: (msg) => {
        if (!isResponseOf(msg, params.responseType)) {
          return null;
        }
        const payload = msg.payload;
        if (payload.requestId !== params.requestId) {
          return null;
        }
        if (!params.selectPayload) {
          return payload;
        }
        return params.selectPayload(payload);
      },
    });
  }
  private sendCorrelatedSessionRequest<TResponseType extends CorrelatedResponseType>(params: {
    requestId?: string;
    message: { type: SessionInboundMessage["type"] } & Record<string, unknown>;
    responseType: TResponseType;
    timeout?: number;
  }): Promise<CorrelatedResponsePayload<TResponseType>>;
  private sendCorrelatedSessionRequest<
    TResponseType extends CorrelatedResponseType,
    TResult,
  >(params: {
    requestId?: string;
    message: { type: SessionInboundMessage["type"] } & Record<string, unknown>;
    responseType: TResponseType;
    timeout?: number;
    selectPayload: (payload: CorrelatedResponsePayload<TResponseType>) => TResult | null;
  }): Promise<TResult>;
  private sendCorrelatedSessionRequest<
    TResponseType extends CorrelatedResponseType,
    TResult,
  >(params: {
    requestId?: string;
    message: { type: SessionInboundMessage["type"] } & Record<string, unknown>;
    responseType: TResponseType;
    timeout?: number;
    selectPayload?: (payload: CorrelatedResponsePayload<TResponseType>) => TResult | null;
  }): Promise<CorrelatedResponsePayload<TResponseType> | TResult> {
    const resolvedRequestId = this.createRequestId(params.requestId);
    const message = SessionInboundMessageSchema.assert({
      ...params.message,
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: params.responseType,
      timeout: params.timeout,
      ...(params.selectPayload ? { selectPayload: params.selectPayload } : {}),
    });
  }
  async getMachineSnapshot(sort: MachineSort) {
    const { snapshot } = await this.call({ type: "machine.snapshot.request", sort });
    return { kind: "snapshot", snapshot } as const;
  }
  /** This host's own machine and the machines it reads over SSH. */
  async listMachines() {
    const { machines } = await this.call({ type: "machine.list.request" });
    return { kind: "machines", machines } as const;
  }
  /** This host's OpenDesign quota, or null where the host has no OpenDesign account. */
  async getOpenDesignUsage({ refresh = false }: { refresh?: boolean } = {}) {
    const { quota } = await this.call({ type: "usage.opendesign.get.request", refresh });
    return { kind: "quota", quota } as const;
  }
  async getRemoteMachineSnapshot(remote: string, sort: MachineSort) {
    return this.callPayload({ type: "machine.remote.snapshot.request", remote, sort });
  }
  async getMachineIcon(key: string) {
    return this.callPayload({ type: "machine.icon.request", key });
  }
  /**
   * The host's connected clients, live.
   * Every caller shares one daemon subscription, as native events do: the daemon keeps one per
   * socket, so a second subscribe would end the first caller's. The last release ends it.
   */
  observeConnectedClients(): ConnectedClientsSubscription {
    let shared = this.connectedClients;
    if (!shared) {
      const created = {
        subscription: this.observe("daemon.clients.subscribe.response", {
          type: "daemon.clients.subscribe.request",
        }),
        holders: 0,
      };
      // A refused subscription, first or on a reconnect's replay, ends itself; the next caller
      // asks again instead of joining it.
      created.subscription.subscribe({
        snapshot: () => {},
        update: () => {},
        error: () => {
          if (this.connectedClients === created) this.connectedClients = null;
        },
      });
      this.connectedClients = created;
      shared = created;
    }
    const entry = shared;
    entry.holders++;
    const stops = new Set<() => void>();
    let released = false;
    return {
      get subscriptionId() {
        return entry.subscription.subscriptionId;
      },
      ready: entry.subscription.ready,
      subscribe: (observer) => {
        if (released) throw new SubscriptionReleasedError();
        const stop = entry.subscription.subscribe(observer);
        stops.add(stop);
        return () => {
          stops.delete(stop);
          stop();
        };
      },
      release: async () => {
        if (released) return;
        released = true;
        for (const stop of stops) stop();
        stops.clear();
        if (--entry.holders > 0) return;
        if (this.connectedClients === entry) this.connectedClients = null;
        await entry.subscription.release();
      },
    };
  }
  private call<T extends CallType, TResult>(
    message: CallMessage<T>,
    options: {
      requestId?: string;
      timeout?: number;
      selectPayload: (payload: CallPayload<T>) => TResult | null;
    },
  ): Promise<TResult>;
  private call<T extends CallType>(
    message: CallMessage<T>,
    options?: { requestId?: string; timeout?: number },
  ): Promise<CallPayload<T>>;
  private call<T extends CallType, TResult>(
    message: CallMessage<T>,
    options: {
      requestId?: string;
      timeout?: number;
      selectPayload?: (payload: CallPayload<T>) => TResult | null;
    } = {},
  ): Promise<CallPayload<T> | TResult> {
    return this.sendCorrelatedSessionRequest({
      ...options,
      message,
      responseType: callResponseType(message.type),
    });
  }
  /** A call answered by its payload alone: the request id is this client's, not the caller's. */
  private async callPayload<T extends CallType>(
    message: CallMessage<T>,
  ): Promise<WithoutRequestId<CallPayload<T>>> {
    return withoutRequestId(await this.call(message));
  }
  private unavailableError(): DaemonConnectionError {
    return new DaemonConnectionError("Transport not connected", "DAEMON_CONNECTION_LOST", {
      serverId: this.destinationServerId,
      cause: this.connectionFailure,
    });
  }
  sendHeartbeat(params: {
    deviceType: "web" | "mobile";
    focusedSessionID?: string;
    lastActivityAt: string;
    appVisible: boolean;
    completionNotifications?: boolean;
    /** This device shows the Board's alerts from this host (a desktop with an OS sender). */
    boardNotifications?: boolean;
  }): void {
    this.sendSessionMessage({
      type: "client_heartbeat",
      deviceType: params.deviceType,
      focusedSessionID: params.focusedSessionID,
      lastActivityAt: params.lastActivityAt,
      appVisible: params.appVisible,
      completionNotifications: params.completionNotifications,
      boardNotifications: params.boardNotifications,
    });
  }
  /** `boardAlerts`: this host pushes the token the Board's alerts too; omitted, the daemon's default (none). */
  registerPushToken(token: string, options: { boardAlerts?: boolean } = {}): void {
    this.sendSessionMessage({
      type: "register_push_token",
      token,
      ...(options.boardAlerts === undefined ? {} : { boardAlerts: options.boardAlerts }),
    });
  }
  async unregisterPushToken(token: string): Promise<void> {
    await this.call(
      { type: "push.unregister.request", token },
      { timeout: PUSH_TOKEN_REVOCATION_TIMEOUT_MS },
    );
  }
  async ping(params?: { requestId?: string; timeoutMs?: number }): Promise<{
    requestId: string;
    clientSentAt: number;
    serverReceivedAt: number;
    serverSentAt: number;
    rttMs: number;
  }> {
    const requestId =
      params?.requestId ?? `ping-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const clientSentAt = Date.now();

    const payload = await this.sendRequest({
      requestId,
      message: { type: "ping", requestId, clientSentAt },
      timeout: params?.timeoutMs ?? 5000,
      select: (msg) => {
        if (msg.type !== "pong") return null;
        if (msg.payload.requestId !== requestId) return null;
        if (typeof msg.payload.serverReceivedAt !== "number") return null;
        if (typeof msg.payload.serverSentAt !== "number") return null;
        return msg.payload;
      },
    });

    return {
      requestId,
      clientSentAt,
      serverReceivedAt: payload.serverReceivedAt,
      serverSentAt: payload.serverSentAt,
      rttMs: Date.now() - clientSentAt,
    };
  }
  private async livenessPing(params?: { timeoutMs?: number }): Promise<number> {
    const timeoutMs = Math.max(1, params?.timeoutMs ?? DEFAULT_LIVENESS_TIMEOUT_MS);
    try {
      return await this.sendPingAwaitRtt(timeoutMs);
    } catch (error) {
      throw toTimeoutError(error, "Liveness check", timeoutMs);
    }
  }
  private sendPingAwaitRtt(timeoutMs: number): Promise<number> {
    if (this.connectionState.status !== "connected" || !this.transport) {
      return Promise.reject(
        new Error(`Transport not connected (status: ${this.connectionState.status})`),
      );
    }

    if (this.pingProbe) {
      return this.pingProbe.promise;
    }

    const startedAt = perfNow();
    const dueAt = Date.now() + timeoutMs;
    let resolveProbe: ((value: number) => void) | null = null;
    let rejectProbe: ((error: Error) => void) | null = null;
    const promise = new Promise<number>((resolve, reject) => {
      resolveProbe = resolve;
      rejectProbe = reject;
    });
    const expire = () => {
      if (this.pingProbe !== probe || this.reconnectIfSuspended(dueAt)) {
        return;
      }
      this.pingProbe = null;
      const error = new PingTimeoutError(timeoutMs);
      probe.reject(error);
      // Keep the deadline fixed so the next ping renews the daemon's socket lease during a long
      // download. Inbound frames prove the link is alive even while the pong waits behind them.
      if (!probe.receivedActivity) {
        this.recordLivenessFailure(toTimeoutError(error, "Liveness check", timeoutMs));
      }
    };
    const probe: PingProbe = {
      promise,
      resolve: (value) => resolveProbe?.(value),
      reject: (error) => rejectProbe?.(error),
      timeoutHandle: setTimeout(expire, timeoutMs),
      startedAt,
      dueAt,
      receivedActivity: false,
    };
    this.pingProbe = probe;

    const rejectSend = (error: unknown) => {
      if (this.pingProbe !== probe) return;
      const sendError = error instanceof Error ? error : new Error(String(error));
      this.rejectPingProbe(sendError);
      this.recordLivenessFailure(sendError);
    };
    try {
      void this.sendJsonMessage({ type: "ping" }).catch(rejectSend);
    } catch (error) {
      rejectSend(error);
    }

    return promise;
  }
  private startLivenessHeartbeat(): void {
    this.stopLivenessHeartbeat();
    this.scheduleNextLivenessHeartbeat();
  }
  private stopLivenessHeartbeat(): void {
    if (!this.livenessHeartbeatTimer) {
      return;
    }
    clearTimeout(this.livenessHeartbeatTimer);
    this.livenessHeartbeatTimer = null;
  }
  private scheduleNextLivenessHeartbeat(): void {
    if (this.connectionState.status !== "connected" || this.livenessHeartbeatTimer) {
      return;
    }
    const dueAt = Date.now() + LIVENESS_HEARTBEAT_INTERVAL_MS;
    this.livenessHeartbeatTimer = setTimeout(() => {
      this.livenessHeartbeatTimer = null;
      if (this.reconnectIfSuspended(dueAt)) return;
      this.livenessPing({ timeoutMs: LIVENESS_HEARTBEAT_TIMEOUT_MS })
        // livenessPing records its own failure before it rejects, and the next heartbeat is scheduled either way.
        .catch(() => {})
        .finally(() => {
          this.scheduleNextLivenessHeartbeat();
        });
    }, LIVENESS_HEARTBEAT_INTERVAL_MS);
  }
  private scheduleHeartbeatTick(listener: () => void): void {
    const tick = this.heartbeatTicks.get(listener);
    if (!this.isConnected || !this.transport || !tick || tick.timer !== undefined) return;
    tick.timer = setTimeout(() => {
      tick.timer = undefined;
      if (!this.isConnected || !this.transport) return;
      try {
        listener();
      } catch (error) {
        this.logger.warn({ err: error }, "Heartbeat listener failed");
      } finally {
        this.scheduleHeartbeatTick(listener);
      }
    }, tick.intervalMs);
  }
  private reconnectIfSuspended(dueAt: number): boolean {
    if (this.suspendDetectionSince === null) return false;
    const lateMs = Date.now() - Math.max(dueAt, this.suspendDetectionSince);
    if (
      lateMs < SUSPEND_DETECTION_THRESHOLD_MS ||
      !this.shouldReconnect ||
      this.config.reconnect?.enabled === false
    ) {
      return false;
    }
    if (
      this.verifyAfterSuspension &&
      this.lastTransportActivityAt !== null &&
      Date.now() - this.lastTransportActivityAt < RESUME_REPLACE_SILENCE_MS
    ) {
      this.logger.info(
        { serverId: this.logServerId, clientIdHash: this.logClientIdHash, lateMs },
        "Suspension detected; verifying connection after sleep",
      );
      this.verifyConnection(true);
    } else this.reconnectAfterSuspension(lateMs);
    return true;
  }
  private reconnectAfterSuspension(
    lateMs?: number,
    reason: ConnectionAttemptReason = "system_resume",
    wake = this.implicitWake,
  ): void {
    this.logger.info(
      { serverId: this.logServerId, clientIdHash: this.logClientIdHash, lateMs },
      "Suspension detected; reconnecting after sleep",
    );
    this.disposeTransport(1001, "Reconnecting after sleep");
    this.scheduleReconnect({
      reason: "Reconnecting after sleep",
      event: "SUSPEND_DETECTED",
      reasonCode: "suspended",
    });
    // Bypass this retry's wait, retaining backoff if the fresh attempt also fails.
    if (this.reconnectTimeout) this.connectOfflineSocket(reason, wake);
  }
  private observe<T extends CorrelatedResponseType>(
    responseType: T,
    message: { type: SessionInboundMessage["type"] } & Record<string, unknown>,
    options?: {
      requestId?: string;
      timeout?: number;
      signal?: AbortSignal;
    },
  ): OwnedSubscription<CorrelatedResponsePayload<T>> {
    let resetSource = false;
    return this.owned.observe<CorrelatedResponsePayload<T>>(
      async (accept) => {
        resetSource = false;
        const requestId = this.createRequestId(options?.requestId);
        const request = SessionInboundMessageSchema.assert({ ...message, requestId });
        try {
          return await this.sendCorrelatedRequest<T, CorrelatedResponsePayload<T>>({
            message: request,
            responseType,
            requestId,
            timeout: options?.timeout,
            selectPayload: (payload): CorrelatedResponsePayload<T> | null => {
              const error = "error" in payload ? payload.error : null;
              const hasSubscription =
                "subscriptionId" in payload &&
                typeof payload.subscriptionId === "string" &&
                payload.subscriptionId.length > 0;
              // A live domain snapshot can report an error and still own a subscription.
              let errorMessage: string | null = null;
              if (typeof error === "string") {
                errorMessage = error;
              } else if (
                !hasSubscription &&
                error &&
                typeof error === "object" &&
                "message" in error &&
                typeof error.message === "string"
              ) {
                errorMessage = error.message;
              }
              if (errorMessage !== null) {
                const Failure = DaemonRpcError;
                throw new Failure({
                  requestId,
                  serverId: this.destinationServerId,
                  requestType: message.type,
                  error: errorMessage,
                  code:
                    error &&
                    typeof error === "object" &&
                    "code" in error &&
                    typeof error.code === "string"
                      ? error.code
                      : undefined,
                });
              }
              accept(payload);
              return payload;
            },
          });
        } catch (error) {
          resetSource = !(error instanceof DaemonRpcError) && this.isConnected;
          throw error;
        }
      },
      options?.signal,
      () => {
        // Reject and release this handle before closing a source with an unknown bootstrap outcome.
        // Closing first would classify the failure as a reconnect and replay the failed request.
        if (resetSource) {
          this.disposeTransport(1001, "Subscription request failed");
          this.scheduleReconnect({ reason: "Subscription request failed" });
        }
      },
    );
  }
  async restartServer(
    reason?: string,
    requestId?: string,
    options?: { timeout?: number },
  ): Promise<RestartRequestedStatusPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.assert({
      type: "restart_server_request",
      ...(reason && reason.trim().length > 0 ? { reason } : {}),
      requestId: resolvedRequestId,
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options?.timeout,
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const restarted = RestartRequestedStatusPayloadSchema(msg.payload);
        if (restarted instanceof ArkErrors) {
          return null;
        }
        if (restarted.requestId !== resolvedRequestId) {
          return null;
        }
        return restarted;
      },
    });
  }
  async getDirectorySuggestions(
    options: {
      query: string;
      limit?: number;
      cwd?: string;
      includeFiles?: boolean;
      includeDirectories?: boolean;
      matchMode?: "fuzzy" | "suffix";
    },
    requestId?: string,
  ): Promise<DirectorySuggestionsPayload> {
    // Home-tree scans on large home dirs can take several seconds; don't cut the suggestion
    // request off early (it would surface as an empty list).
    return this.call(
      {
        type: "directory_suggestions_request",
        query: options.query,
        cwd: options.cwd,
        includeFiles: options.includeFiles,
        includeDirectories: options.includeDirectories,
        matchMode: options.matchMode,
        limit: options.limit,
      },
      { requestId },
    );
  }
  private async requestFileExplorer(
    cwd: string,
    path: string,
    mode: "list" | "file",
    requestId?: string,
    acceptBinary = false,
    maxBytes?: number,
    timeout?: number,
  ): Promise<FileExplorerPayload> {
    return this.call(
      {
        type: "file_explorer_request",
        cwd,
        path,
        mode,
        ...(acceptBinary ? { acceptBinary: true } : {}),
        ...(maxBytes ? { maxBytes } : {}),
      },
      { requestId, timeout },
    );
  }
  async listDirectory(
    cwd: string,
    path: string,
    requestId?: string,
  ): Promise<FileExplorerDirectoryPayload> {
    const payload = await this.requestFileExplorer(cwd, path, "list", requestId);
    if (payload.error) {
      throw new Error(payload.error);
    }
    if (!payload.directory) {
      throw new Error("Directory listing unavailable.");
    }
    return payload.directory;
  }
  /** What a path is, without reading or listing it. Throws the daemon's refusal. */
  async statPath(cwd: string, path: string, requestId?: string): Promise<"file" | "directory"> {
    const payload = await this.call(
      { type: "file_explorer_request", cwd, path, mode: "file", statOnly: true },
      { requestId },
    );
    if (payload.error || !payload.kind) {
      throw new Error(payload.error ?? "File status unavailable.");
    }
    return payload.kind;
  }
  async readFile(
    cwd: string,
    path: string,
    requestId?: string,
    maxBytes?: number,
    timeout?: number,
    onProgress?: (receivedBytes: number, totalBytes: number) => void,
  ): Promise<FileReadResult> {
    const resolvedRequestId = this.createRequestId(requestId);
    return this.fileReads.read(
      resolvedRequestId,
      { cwd, path },
      () => this.requestFileExplorer(cwd, path, "file", resolvedRequestId, true, maxBytes, timeout),
      onProgress,
    );
  }
  observeFile(input: {
    cwd: string;
    path: string;
    signal?: AbortSignal;
  }): OwnedSubscription<CorrelatedResponsePayload<"fs.file.subscribe.response">> {
    return this.observe(
      "fs.file.subscribe.response",
      { type: "fs.file.subscribe.request", cwd: input.cwd, path: input.path },
      { signal: input.signal },
    );
  }
  async subscribeFile(
    input: { cwd: string; path: string; signal?: AbortSignal },
    onUpdate: (version: FileVersion) => void,
  ): Promise<{
    initial: FileVersion;
    subscription: OwnedSubscription<CorrelatedResponsePayload<"fs.file.subscribe.response">>;
    unsubscribe: () => Promise<void>;
  }> {
    const subscription = this.observeFile(input);
    let initial = true;
    subscription.subscribe({
      snapshot: (snapshot) => {
        // The initial version is returned below. Subsequent snapshots repair reconnects.
        if (!initial) onUpdate(snapshot.initial);
        initial = false;
      },
      update: (message) => {
        if (message.type === "fs.file.update") onUpdate(message.payload.version);
      },
    });
    const snapshot = await subscription.ready;
    return { initial: snapshot.initial, subscription, unsubscribe: () => subscription.release() };
  }
  /** Creates a directory: Add project's Create folder. */
  async createDirectory(input: {
    cwd: string;
    parentPath: string;
    name: string;
  }): Promise<CorrelatedResponsePayload<"fs.entry.create.response">> {
    // 0.1.4 peers require this; drop when the floor passes 0.1.4.
    return this.call({ type: "fs.entry.create.request", ...input, kind: "directory" });
  }
  /** Deletes a file or folder under `cwd` (folder-relative or absolute). */
  async deleteEntry(input: {
    cwd: string;
    path: string;
  }): Promise<CorrelatedResponsePayload<"fs.entry.delete.response">> {
    return this.call({ type: "fs.entry.delete.request", ...input });
  }
  async uploadFile(input: FileUploadInput): Promise<FileUploadResult> {
    const bytes = asUint8Array(input.bytes);
    if (!bytes) {
      throw new Error("File bytes are required.");
    }
    // The file frames bypass the send queue, so start only on an open connection.
    await this.whenConnected();
    const uploadTransport = this.transport;
    const resolvedRequestId = this.createRequestId(input.requestId);
    const modifiedAt = input.modifiedAt ?? new Date().toISOString();
    const responsePromise = this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message: {
        type: "file.upload.request",
        fileName: input.fileName,
        mimeType: input.mimeType,
        size: bytes.byteLength,
        modifiedAt,
        requestId: resolvedRequestId,
      },
      responseType: "file.upload.response",
    });

    let settled = false;
    void responsePromise.then(
      () => {
        settled = true;
        return undefined;
      },
      () => {
        settled = true;
        return undefined;
      },
    );
    // A paced transport resolves each frame once it drains; the response may end the upload first.
    const sendFrame = (frame: Uint8Array) =>
      Promise.race([this.sendBinaryFrame(frame), responsePromise]);
    try {
      await sendFrame(
        encodeFileTransferFrame({
          opcode: FileTransferOpcode.FileBegin,
          requestId: resolvedRequestId,
          metadata: {
            mime: input.mimeType,
            size: bytes.byteLength,
            encoding: "binary",
            modifiedAt,
            fileName: input.fileName,
          },
        }),
      );

      if (settled) return await responsePromise;
      const chunkSize = input.chunkSize ?? 128 * 1024;
      for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
        // Native WebSocket.send encodes binary synchronously. Let rendering and
        // incoming messages run between bounded pieces on every platform.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (settled) return await responsePromise;
        if (this.transport !== uploadTransport || this.connectionState.status !== "connected") {
          throw new DaemonConnectionError("Connection changed during file upload");
        }
        await sendFrame(
          encodeFileTransferFrame({
            opcode: FileTransferOpcode.FileChunk,
            requestId: resolvedRequestId,
            payload: bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength)),
          }),
        );
      }

      await sendFrame(
        encodeFileTransferFrame({
          opcode: FileTransferOpcode.FileEnd,
          requestId: resolvedRequestId,
        }),
      );
    } catch (error) {
      this.waiters.failForRequestId(
        resolvedRequestId,
        error instanceof Error ? error : new Error(String(error)),
      );
      throw error;
    }

    return responsePromise;
  }
  async requestDownloadToken(
    cwd: string,
    path: string,
    requestId?: string,
  ): Promise<FileDownloadTokenPayload> {
    return this.call(
      {
        type: "file_download_token_request",
        cwd,
        path,
      },
      { requestId },
    );
  }
  async getDaemonConfig(
    requestId?: string,
  ): Promise<{ requestId: string; config: MutableDaemonConfig }> {
    return this.call(
      {
        type: "get_daemon_config_request",
      },
      { requestId },
    );
  }
  async getDaemonStatus(options?: DaemonStatusOptions): Promise<DaemonStatusPayload> {
    if (!this.lastServerInfoMessage) throw new DaemonConnectionError("Transport not connected");

    return this.call(
      {
        type: "daemon.get_status.request",
      },
      { requestId: options?.requestId, timeout: options?.timeout },
    );
  }
  async reloadDaemonConfig(requestId?: string): Promise<DaemonConfigReloadResponse["payload"]> {
    return this.call({ type: "daemon.config.reload.request" }, { requestId });
  }
  async listDaemonLogs(
    options: { requestId?: string; timeout?: number } = {},
  ): Promise<DaemonLogsListResponse["payload"]> {
    return this.call({ type: "daemon.logs.list.request" }, options);
  }
  async deleteDaemonLogs(input: {
    log: ProblemLogTarget;
    ids: string[];
    requestId?: string;
  }): Promise<string[]> {
    return this.call(
      { type: "daemon.logs.delete.request", log: input.log, ids: input.ids },
      { requestId: input.requestId, selectPayload: (payload) => payload.deleted },
    );
  }
  async clearDaemonLogs(input: { log?: ProblemLogTarget; requestId?: string } = {}): Promise<void> {
    await this.call(
      {
        type: "daemon.logs.clear.request",
        ...(input.log ? { log: input.log } : {}),
      },
      { requestId: input.requestId },
    );
  }

  /** The repositories in or around one folder (the containing repository and nested repositories, bounded). */
  async listGitRepos(directory: string, options: { refresh?: boolean } = {}) {
    return this.callPayload({ type: "git.repos.request", directory, ...options });
  }
  /** The commits removing a worktree would lose, and a free branch name to keep them under. */
  async getUnreachableCommits(directory: string) {
    return this.callPayload({ type: "git.worktree.unreachable.request", directory });
  }
  /** One folder's git state: branch, upstream, ahead/behind and per-file counts (no patches). */
  async getGitStatus(directory: string): Promise<Omit<GitStatusResponse["payload"], "requestId">> {
    return this.callPayload({ type: "git.status.request", directory });
  }
  /** One file's bounded patch against the index (`staged`) or the working tree. */
  async getGitDiff(input: {
    directory: string;
    path: string;
    originalPath?: string;
    staged: boolean;
    context?: number;
    ignoreWhitespace?: boolean;
  }): Promise<Omit<GitDiffResponse["payload"], "requestId">> {
    return this.callPayload({ type: "git.diff.request", ...input });
  }
  async listGitBranches(directory: string, options: { search?: string; limit?: number } = {}) {
    return this.callPayload({ type: "git.branches.request", directory, ...options });
  }
  async listGitCommits(directory: string, options: { base?: string; limit?: number } = {}) {
    return this.callPayload({ type: "git.commits.request", directory, ...options });
  }
  async getGitCommitDiff(directory: string, sha: string) {
    return this.callPayload({ type: "git.commitDiff.request", directory, sha });
  }
  async stageGitPaths(directory: string, input: { paths?: string[]; all?: boolean }) {
    return this.callPayload({ type: "git.stage.request", directory, ...input });
  }
  async unstageGitPaths(directory: string, input: { paths?: string[]; all?: boolean }) {
    return this.callPayload({ type: "git.unstage.request", directory, ...input });
  }
  /** The app confirms first; paths are required and stay inside the repository. */
  async discardGitPaths(
    directory: string,
    input: { paths: string[]; untracked?: boolean; staged?: boolean },
  ) {
    return this.callPayload({ type: "git.discard.request", directory, ...input });
  }
  async commitGitChanges(directory: string, input: { message: string; amend?: boolean }) {
    return this.callPayload({ type: "git.commit.request", directory, ...input });
  }
  async checkoutGitBranch(
    directory: string,
    input: { branch: string; create?: boolean; startPoint?: string },
  ) {
    return this.callPayload({ type: "git.branch.checkout.request", directory, ...input });
  }
  async stashGitChanges(
    directory: string,
    input: { action: "push" | "pop" | "find"; message?: string; entry?: string },
  ) {
    return this.callPayload({ type: "git.stash.request", directory, ...input });
  }
  async syncGit(directory: string, action: "fetch" | "pull" | "push") {
    return this.callPayload({ type: "git.sync.request", directory, action });
  }
  private createRequestId(requestId?: string): string {
    return requestId ?? crypto.randomUUID();
  }
  getLastServerInfoMessage(): ServerInfoStatusPayload | null {
    return this.lastServerInfoMessage;
  }
  /** The route carrying the admitted session, or null while not connected. */
  getActiveRouteId(): string | null {
    return this.connectionState.status === "connected" ? this.activeTransportRouteId() : null;
  }
  private activeTransportRouteId(): string | null {
    return this.transportRoute?.route.id ?? null;
  }
  /** The app pauses primary-route checks while it is hidden. */
  setRouteChecksPaused(paused: boolean): void {
    if (this.routeChecksPaused === paused) return;
    this.routeChecksPaused = paused;
    if (paused) this.stopPrimaryCheck();
    else this.schedulePrimaryCheck();
  }
  private unstartedRoutes(): RouteAttemptEvidence[] {
    return this.routes.map((route, index) => ({
      routeId: route.id,
      index,
      outcome: "not_started",
      startMs: null,
      openMs: null,
    }));
  }
  private routeAdmitted(attempt: ConnectionAttempt | null): void {
    const entry = this.transportRoute;
    if (!entry || this.connectionState.status !== "connected") return;
    const fields = {
      clientIdHash: this.logClientIdHash,
      routeId: entry.route.id,
      ...(attempt ? { routes: attempt.routes } : {}),
    };
    const switched = attempt?.switchFrom !== undefined;
    if (entry.index === 0) {
      if (switched)
        this.logger.info(
          { ...fields, fromRouteId: attempt.switchFrom },
          "Returned to the primary route",
        );
      this.primaryCheckStep = 0;
      return;
    }
    this.logger.info(fields, "Connected through a backup route");
    // A switch that ended on a backup again, as when the primary reaches another daemon, waits
    // longer before the next check instead of starting the schedule over.
    this.primaryCheckStep = switched ? this.primaryCheckStep + 1 : 0;
    this.schedulePrimaryCheck();
  }
  private onBackupRoute(): boolean {
    return (
      this.config.returnToPrimary === true &&
      this.shouldReconnect &&
      this.connectionState.status === "connected" &&
      this.transport !== null &&
      (this.transportRoute?.index ?? 0) > 0
    );
  }
  private schedulePrimaryCheck(): void {
    if (this.primaryCheck || this.routeChecksPaused || !this.onBackupRoute()) return;
    const delays = PRIMARY_ROUTE_CHECK_DELAYS_MS;
    const delay = delays[Math.min(this.primaryCheckStep, delays.length - 1)];
    const check: PrimaryRouteCheck = {
      timer: null,
      dial: null,
      transport: null,
      openMs: 0,
      quietUntil: 0,
      cleanup: [],
    };
    check.timer = setTimeout(() => {
      check.timer = null;
      this.runPrimaryCheck(check);
    }, delay);
    this.primaryCheck = check;
  }
  /** Opens the primary without hello, then switches to it once the client is quiet. */
  private runPrimaryCheck(check: PrimaryRouteCheck): void {
    if (this.primaryCheck !== check) return;
    if (this.routeChecksPaused || !this.onBackupRoute()) {
      this.stopPrimaryCheck();
      return;
    }
    const primary = this.routes[0];
    const dial: RouteDial = new RouteDial(
      [primary],
      {
        createTransport: (route) => this.createRouteTransport(route),
        openTimeoutMs: this.config.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
      },
      {
        open: (win) => {
          if (this.primaryCheck !== check || check.dial !== dial) {
            win.transport.close(1000, "Route check ended");
            return;
          }
          check.dial = null;
          check.transport = win.transport;
          check.openMs = win.openMs;
          check.quietUntil = perfNow() + PRIMARY_ROUTE_QUIET_WAIT_MS;
          const lost = () => {
            if (this.primaryCheck !== check || check.transport !== win.transport) return;
            this.logger.debug(
              { clientIdHash: this.logClientIdHash, routeId: primary.id },
              "Primary route closed before the switch",
            );
            this.endPrimaryCheck(check, 1001);
          };
          check.cleanup = [win.transport.onClose(lost), win.transport.onError(lost)];
          this.tryPrimarySwitch(check);
        },
        failed: (failures) => {
          if (this.primaryCheck !== check || check.dial !== dial) return;
          check.dial = null;
          const last = failures.at(-1);
          this.logger.debug(
            {
              clientIdHash: this.logClientIdHash,
              routeId: primary.id,
              failure: last?.code ?? null,
            },
            "Primary route check failed",
          );
          this.endPrimaryCheck(check);
        },
      },
    );
    check.dial = dial;
    dial.start();
  }
  private tryPrimarySwitch(check: PrimaryRouteCheck): void {
    if (this.primaryCheck !== check || !check.transport) return;
    if (this.routeChecksPaused || !this.onBackupRoute()) {
      this.stopPrimaryCheck();
      return;
    }
    if (this.isQuiet()) {
      this.switchToPrimary(check, check.transport);
      return;
    }
    const remainingMs = check.quietUntil - perfNow();
    if (remainingMs <= 0) {
      this.logger.debug(
        { clientIdHash: this.logClientIdHash, routeId: this.routes[0].id },
        "Primary route open, but the client stayed busy",
      );
      this.endPrimaryCheck(check);
      return;
    }
    check.timer = setTimeout(
      () => {
        check.timer = null;
        this.tryPrimarySwitch(check);
      },
      Math.min(PRIMARY_ROUTE_QUIET_POLL_MS, remainingMs),
    );
  }
  /** Ends this check and schedules the next one, further out. */
  private endPrimaryCheck(check: PrimaryRouteCheck, code = 1000): void {
    if (this.primaryCheck !== check) return;
    this.stopPrimaryCheck(code);
    this.primaryCheckStep += 1;
    this.schedulePrimaryCheck();
  }
  private stopPrimaryCheck(code = 1000, reason = "Route check ended"): void {
    const check = this.primaryCheck;
    if (!check) return;
    this.primaryCheck = null;
    if (check.timer) clearTimeout(check.timer);
    check.timer = null;
    for (const cleanup of check.cleanup.splice(0)) cleanup();
    check.dial?.cancel(code, reason);
    check.dial = null;
    const transport = check.transport;
    check.transport = null;
    if (transport) {
      try {
        transport.close(code, reason);
      } catch {
        // already closing
      }
    }
  }
  /**
   * Nothing a switch would interrupt: no request or OpenCode call waiting for its reply, no queued
   * send, no frame still draining, no file transfer, no connection check and
   * no ping, which a latency measurement can share.
   */
  private isQuiet(): boolean {
    const transport = this.transport;
    return (
      transport !== null &&
      this.waiters.size === 0 &&
      !this.opencode.busy &&
      this.pendingSendQueue.length === 0 &&
      !this.drainingWrites.has(transport) &&
      !this.fileReads.busy &&
      this.connectionVerification === null &&
      this.pingProbe === null
    );
  }
  /**
   * The backup dropped while a check holds the primary open: carry on over the primary instead of
   * backing off. Requests on the backup are lost, as on any drop.
   */
  private adoptHeldPrimary(cause: ReconnectCause): boolean {
    const check = this.primaryCheck;
    const primary = check?.transport;
    if (!check || !primary) return false;
    const error = new DaemonConnectionError(
      cause.reason ?? "Connection lost",
      "DAEMON_CONNECTION_LOST",
      { serverId: this.destinationServerId, cause: cause.failure },
    );
    this.connectionFailure = cause.failure;
    this.waiters.clear(error, true);
    this.rejectPendingSendQueue(error);
    this.rejectPingProbe(error);
    this.switchToPrimary(check, primary, cause.reasonCode ?? "transport_closed");
    return true;
  }
  /**
   * Closes the backup and says hello on the open primary with the same client ID. The backup gets
   * a dropped transport's teardown, so subscriptions restore once when the primary is admitted.
   * A primary that fails before admission hands the attempt to the backups (`failAdoptedRoute`).
   */
  private switchToPrimary(
    check: PrimaryRouteCheck,
    transport: DaemonTransport,
    reasonCode = "route_switch",
  ): void {
    const from = this.transportRoute;
    const primary = this.routes[0];
    for (const cleanup of check.cleanup.splice(0)) cleanup();
    if (check.timer) clearTimeout(check.timer);
    check.timer = null;
    check.transport = null;
    this.primaryCheck = null;
    const openMs = Math.round(check.openMs);
    this.logger.info(
      {
        clientIdHash: this.logClientIdHash,
        fromRouteId: from?.route.id ?? null,
        routeId: primary.id,
        openMs,
        reasonCode,
      },
      "Returning to the primary route",
    );
    this.disposeTransport(1000, "Returning to the primary route");
    const routes = this.unstartedRoutes();
    routes[0] = { routeId: primary.id, index: 0, outcome: "won", startMs: 0, openMs };
    const attempt: ConnectionAttempt = {
      reason: "retry",
      startedAt: perfNow(),
      openedAt: null,
      backoffMs: 0,
      wallStartedAt: Date.now(),
      routes,
      routeId: null,
      ...(from ? { switchFrom: from.route.id } : {}),
    };
    this.connectionAttempt = attempt;
    this.lastCloseCodeValue = null;
    this.lastServerInfoMessage = null;
    this.authFailureReasonValue = null;
    this.incompatibleProtocolValue = false;
    this.helloSent = false;
    this.logger.debug(
      { id: attempt, reason: attempt.reason, backoffMs: 0 },
      "DaemonClientAttemptStarted",
    );
    this.updateConnectionState(
      { status: "connecting", attempt: this.reconnectAttempt, reason: attempt.reason },
      { event: "ROUTE_SWITCH", reasonCode, routeId: primary.id },
    );
    this.adoptTransport(attempt, transport, { route: primary, index: 0 }, 0);
  }
  private async sendHelloMessage(): Promise<void> {
    const transport = this.transport;
    if (!transport) {
      this.scheduleReconnect({
        reason: "Transport unavailable before hello",
        event: "HELLO_TRANSPORT_MISSING",
        reasonCode: "transport_error",
      });
      return;
    }

    try {
      if (this.transport !== transport) return;
      const auth = this.helloAuth;
      // A write that fails after admission closes the transport, and reconnect owns recovery.
      void this.sendJsonMessage({
        type: "hello",
        ...(this.config.sessionPermissions
          ? { sessionPermissions: this.config.sessionPermissions }
          : {}),
        clientId: this.config.clientId,
        clientType: this.config.clientType ?? "cli",
        protocolVersion: 2,
        ...(auth ? { auth } : {}),
        ...(this.config.appVersion ? { appVersion: this.config.appVersion } : {}),
        ...(this.config.clientInfo ? { clientInfo: this.config.clientInfo } : {}),
        ...(this.config.check ? { check: true } : {}),
        ...(this.config.createTextFrameReader && !this.textFramesFailed
          ? { compression: [TEXT_COMPRESSION_ENCODING] }
          : {}),
      }).catch(() => undefined);
      this.helloSent = true;
    } catch (error) {
      if (this.failAdoptedRoute("hello_send_failed", { code: 1001, reason: "Reconnecting" }))
        return;
      const message = error instanceof Error ? error.message : "Failed to send hello message";
      this.lastErrorValue = message;
      this.scheduleReconnect({
        reason: message,
        event: "HELLO_SEND_FAILED",
        reasonCode: "transport_error",
      });
    }
  }
  /**
   * A route that reached another daemon is that route's failure while the attempt has routes it
   * has not tried. Otherwise the attempt fails as a mismatch.
   */
  private rejectServer(serverId: string): void {
    const attempt = this.connectionAttempt;
    if (attempt && this.connectionState.status === "connecting") {
      attempt.mismatch = serverId;
      if (this.failAdoptedRoute("server_mismatch", { code: 1008, reason: "Unexpected server" }))
        return;
    }
    this.failServerMismatch(serverId);
  }
  private failServerMismatch(serverId: string): void {
    this.serverMismatchValue = true;
    this.disposeTransport(1008, "Unexpected server");
    this.scheduleReconnect({
      reason: `This address reached another daemon (${serverId}).`,
      event: "SERVER_MISMATCH",
      reasonCode: "server_mismatch",
    });
  }
  private disposeTransport(code = 1001, reason = "Reconnecting"): void {
    this.owned.disconnected();

    this.stopLivenessHeartbeat();
    for (const tick of this.heartbeatTicks.values()) {
      clearTimeout(tick.timer);
      tick.timer = undefined;
    }
    this.cleanupTransport();
    this.stopPrimaryCheck(code, reason);
    const dial = this.routeDial;
    this.routeDial = null;
    dial?.cancel(code, reason);
    const transport = this.transport;
    this.transport = null;
    this.transportRoute = null;
    if (transport) {
      try {
        transport.close(code, reason);
      } catch {
        // no-op
      }
    }
  }
  private cleanupTransport(): void {
    this.resetConnectTimeout();
    if (this.pendingGenericTransportErrorTimeout) {
      clearTimeout(this.pendingGenericTransportErrorTimeout);
      this.pendingGenericTransportErrorTimeout = null;
    }
    for (const cleanup of this.transportCleanup) {
      try {
        cleanup();
      } catch {
        // no-op
      }
    }
    this.transportCleanup = [];
  }
  private resetConnectTimeout(): void {
    if (!this.connectTimeout) {
      return;
    }
    clearTimeout(this.connectTimeout);
    this.connectTimeout = null;
  }
  /** Returns a promise when the frame's text comes later; it never rejects. */
  private handleTransportMessage(
    data: unknown,
    textReader?: TextFrameReader,
  ): Promise<void> | undefined {
    const rawData = data && typeof data === "object" && "data" in data ? data.data : data;

    const rawBytes = asUint8Array(rawData);
    if (
      textReader &&
      rawBytes &&
      typeof rawData !== "string" &&
      rawBytes[0] === COMPRESSED_TEXT_OPCODE
    ) {
      let text: string | Promise<string>;
      try {
        text = textReader.read(rawBytes);
      } catch (error) {
        this.dropUnreadableFrame(error);
        return undefined;
      }
      if (typeof text === "string") {
        this.handleJsonPayload(text);
        return undefined;
      }
      const transport = this.transport;
      return text.then(
        (value) => {
          if (this.transport === transport) this.handleJsonPayload(value);
          return undefined;
        },
        (error: unknown) => {
          if (this.transport === transport) this.dropUnreadableFrame(error);
          return undefined;
        },
      );
    }
    if (rawBytes && this.tryHandleBinaryFrame(rawBytes)) {
      this.inboundFrameCount += 1;
      this.reportResumeVerification(false);
      return undefined;
    }
    const payload = decodeMessageData(rawData);
    if (!payload) {
      return undefined;
    }
    this.handleJsonPayload(payload);
    return undefined;
  }
  private dropUnreadableFrame(error: unknown): void {
    // Every later frame refers back into the window this one would have filled.
    this.logger.warn({ err: String(error) }, "DaemonClientInflateFailed");
    this.textFramesFailed = true;
    const reason = "Couldn't read a compressed frame from the host";
    this.lastErrorValue = reason;
    this.disposeTransport(1007, "Unreadable frame");
    this.scheduleReconnect({ reason, event: "INFLATE_FAILED", reasonCode: "inflate_failed" });
  }
  private handleJsonPayload(payload: string): void {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(payload);
    } catch {
      return;
    }
    // A parsed frame proves dispatch activity across mixed versions even if this client's
    // schema cannot consume it. Envelope pongs only prove the outer socket handler.
    if (
      parsedJson === null ||
      typeof parsedJson !== "object" ||
      !("type" in parsedJson) ||
      parsedJson.type !== "pong"
    ) {
      this.inboundFrameCount += 1;
      this.reportResumeVerification(false);
    }

    const parsed = this.validateJsonPayload(parsedJson);
    if (!parsed) return;

    this.consecutiveLivenessFailures = 0;

    if (parsed.data.type === "pong") {
      this.resolvePingProbe();
      return;
    }
    if (parsed.data.type === "hello.rejected") {
      const reasonMessage = {
        password_required: "Password required",
        incorrect_password: "Incorrect password",
        incompatible_protocol: "Incompatible protocol version",
      };
      this.lastErrorValue = reasonMessage[parsed.data.reason];
      this.incompatibleProtocolValue = parsed.data.reason === "incompatible_protocol";
      this.authFailureReasonValue =
        parsed.data.reason === "incompatible_protocol" ? null : parsed.data.reason;
      return;
    }

    this.handleSessionMessage(parsed.data.message);
  }
  private validateJsonPayload(parsedJson: unknown) {
    const parsed = validateWSOutboundMessage(parsedJson);
    if (!parsed.success) {
      const responseIdentity = extractCorrelatedResponseIdentity(parsedJson);
      const envelopeType =
        parsedJson != null &&
        typeof parsedJson === "object" &&
        "type" in parsedJson &&
        typeof parsedJson.type === "string"
          ? parsedJson.type
          : "unknown";
      const msgType = responseIdentity?.responseType ?? envelopeType;
      this.logger.warn({ msgType, error: parsed.error.summary }, "Message validation failed");
      if (responseIdentity) {
        this.waiters.failForRequestId(
          responseIdentity.requestId,
          new DaemonProtocolError(responseIdentity),
        );
      }
      return null;
    }

    return parsed;
  }
  private tryHandleBinaryFrame(rawBytes: Uint8Array): boolean {
    const fileFrame = decodeFileTransferFrame(rawBytes);
    if (fileFrame) {
      this.consecutiveLivenessFailures = 0;
      this.fileReads.handle(fileFrame);
      return true;
    }

    return false;
  }
  private updateConnectionState(
    next: ConnectionState,
    metadata?: { event: string; reason?: string; reasonCode?: string; routeId?: string | null },
  ): void {
    if (next.status === "connected") this.finishConnectionAttempt("online");
    const previous = this.connectionState;
    this.connectionState = next;
    const reasonFromNext =
      next.status === "disconnected" && typeof next.reason === "string" ? next.reason : null;
    const reason = metadata?.reason ?? reasonFromNext;
    const reasonCode = metadata?.reasonCode ?? toReasonCode(reason);
    this.logger.debug(
      {
        serverId: this.logServerId,
        clientIdHash: this.logClientIdHash,
        from: previous.status,
        to: next.status,
        event: metadata?.event ?? "STATE_UPDATE",
        closeCode: this.lastCloseCodeValue,
        reasonCode,
        reason,
        routeId: metadata?.routeId === undefined ? this.activeTransportRouteId() : metadata.routeId,
      },
      "DaemonClientTransition",
    );
    for (const listener of this.connectionListeners) {
      try {
        listener(next);
      } catch {
        // no-op
      }
    }
  }
  setSuspendDetection(enabled: boolean, options?: { verifyBeforeReconnect: boolean }): void {
    if (options) this.verifyAfterSuspension = options.verifyBeforeReconnect;
    if (!enabled && this.connectionVerification) {
      this.connectionVerification = null;
      this.reportResumeVerification(false);
      this.scheduleNextLivenessHeartbeat();
    }
    if (!enabled) {
      this.retryInterrupts.cancelDeferred();
      this.suspendDetectionSince = null;
      this.implicitWake = {};
    } else this.suspendDetectionSince ??= Date.now();
  }
  setReconnectEnabled(enabled: boolean): void {
    this.config = { ...this.config, reconnect: { ...this.config.reconnect, enabled } };
    if (!enabled) this.retryInterrupts.cancelDeferred();
    if (!enabled && this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
  }
  private scheduleReconnect(input?: ReconnectCause): void {
    const routeId = this.activeTransportRouteId();
    const quick = this.quickReconnectWake();
    if (quick) this.lastQuickRetryWake = quick;
    this.finishConnectionAttempt("failed", input?.reasonCode);
    this.disposeTransport();
    this.connectedAt = null;
    this.lastTransportActivityAt = null;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    const wasDisposed = this.connectionState.status === "disposed";
    const reason = input?.reason;

    if (typeof reason === "string" && reason.trim().length > 0) {
      this.lastErrorValue = reason.trim();
    }

    // Clear all pending waiters and queued sends since the connection was lost
    // and responses from the previous connection will never arrive.
    const connectionError = new DaemonConnectionError(
      reason ?? "Connection lost",
      "DAEMON_CONNECTION_LOST",
      {
        serverId: this.destinationServerId,
        cause: input?.failure,
      },
    );
    this.connectionFailure = input?.failure;
    this.waiters.clear(connectionError, true);
    this.rejectPendingSendQueue(connectionError);
    this.rejectPingProbe(connectionError);
    this.lastServerInfoMessage = null;

    if (this.authFailureReasonValue) this.setReconnectEnabled(false);

    if (wasDisposed) {
      this.rejectConnect(new Error(reason ?? "Daemon client is disposed"));
      return;
    }
    this.pendingQuickWake = quick;
    this.emitDisconnectedStateForReconnect(reason, input, routeId);
    if (!this.shouldReconnect || this.config.reconnect?.enabled === false) {
      this.rejectConnect(
        this.authFailureReasonValue
          ? new DaemonAuthenticationError(this.authFailureReasonValue)
          : (input?.failure ?? new Error(reason ?? "Transport disconnected before connect")),
      );
      return;
    }

    this.armReconnectTimer();
  }
  private quickReconnectWake(): object | undefined {
    const attempt = this.connectionAttempt;
    if (
      !this.config.reconnect?.quickForegroundRetry ||
      this.suspendDetectionSince === null ||
      this.authFailureReasonValue ||
      this.incompatibleProtocolValue ||
      this.serverMismatchValue ||
      attempt?.reason === "quick_retry" ||
      attempt?.wake === this.lastQuickRetryWake
    )
      return undefined;
    return attempt?.wake;
  }
  private emitDisconnectedStateForReconnect(
    reason: string | undefined,
    input: ReconnectCause | undefined,
    routeId: string | null,
  ): void {
    this.reconnectDelayMs = this.pendingQuickWake
      ? foregroundConnectRetryDelayMs()
      : this.nextReconnectDelay();
    this.updateConnectionState(
      {
        status: "disconnected",
        ...(input?.failure && "code" in input.failure && typeof input.failure.code === "string"
          ? { failureCode: input.failure.code }
          : {}),
        ...(this.shouldReconnect && this.config.reconnect?.enabled !== false
          ? {
              nextRetryAt: new Date(Date.now() + this.reconnectDelayMs).toISOString(),
            }
          : {}),
        ...(reason ? { reason } : {}),
      },
      {
        event: input?.event ?? "TRANSPORT_CLOSE",
        ...((input?.logReason ?? reason) ? { reason: input?.logReason ?? reason } : {}),
        ...(input?.reasonCode ? { reasonCode: input.reasonCode } : {}),
        routeId,
      },
    );
  }
  private nextReconnectDelay(): number {
    const now = perfNow();
    this.offlineSince ??= now;
    if (now - this.offlineSince < RECONNECT_LADDER_WINDOW_MS) {
      const step = Math.min(this.reconnectAttempt, RECONNECT_LADDER_MS.length - 1);
      return RECONNECT_LADDER_MS[step] * (0.75 + Math.random() * 0.25);
    }
    const baseDelay = this.config.reconnect?.baseDelayMs ?? DEFAULT_RECONNECT_BASE_DELAY_MS;
    const prolonged = this.config.reconnect?.prolongedOffline;
    const maxDelay =
      prolonged && now - this.offlineSince >= prolonged.afterMs
        ? prolonged.maxDelayMs
        : (this.config.reconnect?.maxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS);
    return Math.max(
      Math.min(baseDelay, maxDelay),
      Math.min(baseDelay * 2 ** this.reconnectAttempt, maxDelay) * (0.5 + Math.random() * 0.5),
    );
  }
  private armReconnectTimer(): void {
    const attempt = this.reconnectAttempt;
    const delay = this.reconnectDelayMs;
    const quick = this.pendingQuickWake;
    if (!quick) this.reconnectAttempt = attempt + 1;
    this.retryScheduledAt = perfNow();
    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null;
      if (!this.shouldReconnect) {
        return;
      }
      if (quick && this.suspendDetectionSince === null) {
        this.pendingQuickWake = undefined;
        this.reconnectDelayMs = this.nextReconnectDelay();
        this.armReconnectTimer();
        return;
      }
      void this.attemptConnect(quick ? "quick_retry" : "backoff", quick);
    }, delay);
  }
  private resolvePingProbe(): void {
    const probe = this.pingProbe;
    if (!probe) {
      return;
    }
    // This is not a latency check. While the event loop runs, the probe's timeout settles it at
    // its deadline, so a slow pong finds no probe. A pong can settle it this late only when the
    // timeout is overdue too: the process slept with the pong buffered on the socket, and on wake
    // the event loop delivered it first. The far side may have dropped the link since.
    if (this.reconnectIfSuspended(probe.dueAt)) return;
    this.pingProbe = null;
    clearTimeout(probe.timeoutHandle);
    probe.resolve(perfNow() - probe.startedAt);
  }
  private rejectPingProbe(error: Error): void {
    const probe = this.pingProbe;
    if (!probe) {
      return;
    }
    this.pingProbe = null;
    clearTimeout(probe.timeoutHandle);
    probe.reject(error);
  }
  private recordLivenessFailure(error: Error): void {
    if (this.transport && this.drainingWrites.has(this.transport)) return;
    this.consecutiveLivenessFailures += 1;
    if (this.consecutiveLivenessFailures < LIVENESS_FAILURE_RECONNECT_THRESHOLD) {
      return;
    }
    this.consecutiveLivenessFailures = 0;
    this.lastErrorValue = error.message;
    this.disposeTransport(1001, "Liveness check timed out");
    this.scheduleReconnect({
      reason: error.message,
      event: "LIVENESS_TIMEOUT",
      reasonCode: "liveness_timeout",
    });
  }
  private handleSessionMessage(msg: SessionOutboundMessage): void {
    this.deliverSessionMessage(msg);
  }
  private deliverSessionMessage(msg: SessionOutboundMessage): void {
    const consumerMessage = msg;

    if (consumerMessage.type === "status") {
      const serverInfo = parseServerInfoStatusPayload(consumerMessage.payload);
      if (serverInfo && this.expectedServerId && serverInfo.serverId !== this.expectedServerId) {
        this.rejectServer(serverInfo.serverId);
        return;
      }
      if (serverInfo) {
        // A mismatch reads until the expected daemon answers, not only until the next attempt.
        this.serverMismatchValue = false;
        this.lastServerInfoMessage = serverInfo;
        this.destinationServerId = serverInfo.serverId;
        this.connectionFailure = undefined;
        if (this.connectionState.status === "connecting") {
          const attempt = this.connectionAttempt;
          this.resetConnectTimeout();
          this.connectedAt = Date.now();
          this.lastTransportActivityAt = this.connectedAt;
          this.updateConnectionState({ status: "connected" }, { event: "HELLO_SERVER_INFO" });
          this.startLivenessHeartbeat();
          for (const listener of this.heartbeatTicks.keys()) this.scheduleHeartbeatTick(listener);
          this.owned.restore();

          this.flushPendingSendQueue();
          this.resolveConnect();
          this.routeAdmitted(attempt);
        }
      }
    }

    if (this.rawMessageListeners.size > 0) {
      for (const handler of this.rawMessageListeners) {
        try {
          handler(consumerMessage);
        } catch {
          // no-op
        }
      }
    }

    const handlers = this.messageHandlers.get(consumerMessage.type);
    if (handlers) {
      for (const handler of handlers) {
        try {
          handler(consumerMessage);
        } catch {
          // no-op
        }
      }
    }

    const service = answeredUpstream(consumerMessage);
    if (service !== null) this.logger.debug({ service }, "Upstream answered");
    this.waiters.resolve(consumerMessage);
    this.owned.receive(consumerMessage);
  }
}

export type {
  DaemonTransport,
  DaemonTransportFactory,
  WebSocketFactory,
  WebSocketLike,
} from "./daemon-client-transport.js";

export { DaemonMessageTooLargeError } from "./daemon-client-transport-utils.js";

export { SubscriptionReleasedError } from "./connection/owned.js";
