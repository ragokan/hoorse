import { retiredRequestMessage } from "./retired-requests.js";
import { MachineIconCache } from "../machine/icons.js";
import { AzureCosts } from "../azure-costs/index.js";
import { RemoteMachines } from "../machine/remote.js";
import { OpenDesignQuotaService } from "../opendesign/service.js";
import { UsageCache } from "../utils/usage-cache.js";
import type { Server, WebSocketHandler } from "bun";
import { extractWsBearerProtocol } from "./auth.js";
import { join } from "path";
import { getHostName } from "./host-name.js";
import type { DownloadTokenStore } from "./file-download/token-store.js";

import type pino from "pino";
import { type, type ArkErrors } from "arktype";
import { type DaemonConfigStore } from "./daemon-config-store.js";
import {
  type ServerInfoStatusPayload,
  type SessionOutboundMessage,
  type WSHelloMessage,
  type WSInboundMessage,
  WSHelloMessageSchema,
  WSInboundMessageSchema,
  type WSOutboundMessage,
  wrapSessionMessage,
  SESSION_INBOUND_MESSAGE_TYPES,
} from "@hoorse/protocol/messages";
import { asUint8Array, decodeBinaryFrame } from "@hoorse/protocol/binary-frames/index";
import { TEXT_COMPRESSION_ENCODING } from "@hoorse/protocol/binary-frames/compressed-text";
import { field } from "@hoorse/protocol/guards";
import type { HostnamesConfig } from "./hostnames.js";
import { isHostnameAllowed } from "./hostnames.js";
import { Session, type ConnectedClientsSource } from "./session.js";
import {
  ConnectedClientsNotifier,
  listConnectedClients,
  type ClientSocketPath,
} from "./connected-clients/index.js";
import type { SessionLifecycleIntent } from "./session/server-control/server-control-session.js";
import { createPushNotifications, type PushNotifications } from "./push/index.js";
import type { PushAudience } from "./push/index.js";
import { type DaemonAuth } from "./auth.js";
import {
  type AdmissionFailure,
  type SessionAdmission,
  resolveSessionAdmission,
} from "./session-admission-auth.js";
import { normalizeClientRestartRpcReason } from "./lifecycle-reasons.js";
import type { DaemonRuntimeConfig } from "./session/daemon/daemon-session.js";
import { OWNER_PERMISSIONS, type DaemonPermission } from "./authorization/index.js";
import type { OpenCodeScope } from "../opencode/scope.js";
import {
  APPLICATION_SOCKET_LEASE_CHECK_INTERVAL_MS,
  ApplicationSocketLease,
  BunPhysicalSocket,
  type PhysicalSocketData,
  MAX_PHYSICAL_SOCKET_BUFFERED_BYTES,
  outboundFrameByteLength,
  sendPhysicalFrame,
  sendPhysicalFrameAndWait,
} from "./websocket/physical-socket.js";
import {
  createSlowRequestLimiter,
  diagnosticClientId,
  describeSlowConnect,
  recordResponseBytes,
  trackSlowRequest,
} from "./slow-request.js";
import { OriginRejections } from "./origin-rejections.js";
import { readPersistedConfig } from "./persisted-config.js";
import { acceptEncryptedSocket } from "./websocket/encrypted-socket.js";
import {
  CHECK_REQUESTS,
  createWebSocketConnectionIdentity,
  isWebSocketSameOrigin,
  sessionConnectionKey,
  socketPath,
  toConnectionLogFields,
  type SocketRequestMetadata,
  type WebSocketConnectionIdentity,
} from "./websocket/connection-identity.js";
import { encodeDaemonPublicKey, sealedByteLength, type E2eeKeyPair } from "@hoorse/client/e2ee";

const knownRequestTypes: ReadonlySet<string> = new Set(SESSION_INBOUND_MESSAGE_TYPES);

const WS_CLOSE_DAEMON_AUTH_FAILED = 4401;

interface PendingConnection {
  connectionLogger: pino.Logger;
  helloTimeout: ReturnType<typeof setTimeout> | null;
  identity: WebSocketConnectionIdentity;
  admission: SessionAdmission | null;
  // The person the daemon's extension identified at the upgrade, admitted without the password.
  principalId?: string;
  // Admitted by the extension's credentials alone (SocketRequestMetadata.extensionOnly).
  extensionOnly?: boolean;
  releaseHandshake?: () => void;
  authenticating: boolean;
  /** `performance.now()` when the socket opened, when its hello arrived and when it was admitted. */
  acceptedAt: number;
  helloAt?: number;
  admittedAt?: number;
}

interface WebSocketServerConfig {
  /** The daemon's encrypted route key; without one `/ws/e2ee` is refused and not advertised. */
  e2eeKeyPair?: E2eeKeyPair | null;
  opencodeBridge?: import("../opencode/index.js").OpenCodeBridge;
  allowedOrigins?: Set<string>;
  hostnames?: HostnamesConfig;
  getAllowedOrigins?: () => Set<string>;
  getHostnames?: () => HostnamesConfig | undefined;
  expoPushAccessToken?: string;
  /** Exists so tests can point push at a local fake of Expo. */
  expoPushBaseUrl?: string;
  /** How long a socket may stay silent before `hello`. Exists so tests need not wait 15 s. */
  helloTimeoutMs?: number;
  /** How long a dropped session waits for its client to return. Exists so tests need not wait 90 s. */
  sessionReconnectGraceMs?: number;
  /** A principal's view of the OpenCode tunnel when the daemon serves several people; undefined sees everything. */
  openCodeScope?: (principalId: string) => OpenCodeScope | undefined;
  /** The extension's own credentials for a hello's password (extension.ts `admitPassword`). */
  admitPassword?: (password: string) => { principalId: string } | undefined;
  /** Who may hear about a session when the daemon serves several people; absent, every device does. */
  pushAudience?: PushAudience;
}

function logRejectedHello(
  pending: PendingConnection,
  message: WSHelloMessage,
  rejection: AdmissionFailure,
): void {
  const fields = { clientId: message.clientId, credentialKind: message.auth?.kind };
  if (rejection === "password_required") {
    pending.connectionLogger.info(fields, "Rejected hello without a daemon password");
  } else if (rejection === "incorrect_password") {
    pending.connectionLogger.warn(fields, "Rejected hello with an invalid daemon password");
  } else {
    pending.connectionLogger.warn(fields, "Refused hello while too many password checks wait");
  }
}

const FRAME_DROPPED = "physical_frame_dropped";

/** Bun drops a send past its backpressure margin; the caller reports the close once. */
function frameDropped(): Error {
  return Object.assign(new Error("Physical WebSocket dropped a frame at its backpressure limit"), {
    code: FRAME_DROPPED,
  });
}

function closeSocketQuietly(ws: WebSocketLike, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    // The transport may already be closed.
  }
}

async function closeSocketAndWait(ws: WebSocketLike): Promise<void> {
  // WebSocket.CLOSED = 3
  if (ws.readyState === 3) return;
  ws.close();
  await ws.closed;
}

function readMessageType(parsed: unknown): string | undefined {
  if (typeof parsed !== "object" || parsed === null || !("type" in parsed)) return undefined;
  return typeof parsed.type === "string" ? parsed.type : undefined;
}

interface IssueSummary {
  issueCount: number;
  issuePaths: string[];
}

/** Keep diagnostics bounded and omit rejected values, which can contain credentials. */
function summarizeIssues(error: ArkErrors): IssueSummary {
  const issuePaths = error.issues
    .slice(0, LOGGED_ISSUE_PATHS)
    .map((issue) => issue.path.join(".").slice(0, 200));
  return { issueCount: error.issues.length, issuePaths };
}

function bufferFromWsData(data: Buffer | string): Buffer {
  return typeof data === "string" ? Buffer.from(data) : data;
}

export interface WebSocketLike {
  readyState: number;
  send: (data: string | Uint8Array | ArrayBuffer) => number | void | Promise<void>;
  waitForDrain?: () => Promise<void>;
  close: (code?: number, reason?: string) => void;
  terminate?: () => void;
  /** The one consumer's handlers, set by `bindSocketHandlers`. */
  onMessage: (data: string | Buffer) => void;
  onClose: (code: number, reason: string) => void;
  onError: (error: unknown) => void;
  /** Settles once the socket has closed. */
  readonly closed: Promise<void>;
}

interface SessionConnectionBase {
  permissionCeiling?: readonly DaemonPermission[];
  session: Session;
  principalId: string;
  sessionKey: string;
  clientId: string;
  diagnosticClientId: string;
  clientType: WSHelloMessage["clientType"];
  clientInfo: NonNullable<WSHelloMessage["clientInfo"]> | null;
  /**
   * The hello said this is a one-off check and it has asked for nothing since, so Devices leaves it
   * out. Any message beyond ping ends that: a "check" that does work is listed.
   */
  check: boolean;
  appVersion: string | null;
  /** Epoch milliseconds of the first hello. */
  connectedAt: number;
  /** Where the latest socket came from, kept while the session waits for its client. */
  lastPath: ClientSocketPath;
  connectionLogger: pino.Logger;
  sockets: Set<WebSocketLike>;
}

interface SessionConnection extends SessionConnectionBase {
  externalDisconnectCleanupTimeout: ReturnType<typeof setTimeout> | null;
}

interface SocketSessionOptions {
  clientId: string;
  principalId: string;
  permissions: readonly DaemonPermission[];
  connectionLogger: pino.Logger;
  onMessage: (message: SessionOutboundMessage) => void;
  onMessageToSource?: (source: object, message: SessionOutboundMessage) => void | Promise<void>;
  onBinaryMessage?: (frame: Uint8Array) => void;
  onBinaryMessageToSource?: (source: object, frame: Uint8Array) => Promise<void>;
  onLifecycleIntent?: (intent: SessionLifecycleIntent) => void;
}

interface ClosePhysicalSocketParams {
  ws: WebSocketLike;
  logMessage: string;
  logFields?: Record<string, unknown>;
  /** Defaults to warn: the daemon cut off a client that was still talking to it. */
  level?: "info" | "warn";
}

const DEFAULT_SESSION_RECONNECT_GRACE_MS = 90_000;

const DEFAULT_HELLO_TIMEOUT_MS = 15_000;

const WS_CLOSE_HELLO_TIMEOUT = 4001;
/**
 * Extension-only upgrades (a Trustme device path, open to the internet) not yet admitted: each holds a place from its
 * upgrade through the encrypted handshake and hello (both under the hello timeout) until it is admitted or closed.
 */
const MAX_EXTENSION_ONLY_HANDSHAKES = 32;

const WS_CLOSE_INVALID_HELLO = 4002;

const WS_CLOSE_INCOMPATIBLE_PROTOCOL = 4003;

const WS_CLOSE_SERVER_SHUTDOWN = 1001;

const WS_CLOSE_MESSAGE_TOO_BIG = 1009;

const WS_CLOSE_TRY_AGAIN_LATER = 1013;

const WS_PROTOCOL_VERSION = 2;

// A hello is a few hundred bytes. Bun buffers up to 100 MiB before the daemon sees a
// frame, so refuse a larger unadmitted frame before decoding or parsing it.
const MAX_PENDING_MESSAGE_BYTES = 64 * 1024;

const LOGGED_ISSUE_PATHS = 5;

class MissingDaemonVersionError extends Error {
  constructor() {
    super("HoorseWebSocketServer requires a non-empty daemonVersion.");
    this.name = "MissingDaemonVersionError";
  }
}

export class HoorseWebSocketServer {
  private readonly machineIcons: MachineIconCache;
  private readonly azureCosts: AzureCosts | undefined;
  private readonly remoteMachines: RemoteMachines;
  private readonly openDesignQuota: OpenDesignQuotaService;
  private readonly usageCache: UsageCache;
  private readonly logger: pino.Logger;
  private readonly originRejections = new OriginRejections();
  private readonly allowSlowRequest = createSlowRequestLimiter();
  private readonly pendingConnections: Map<WebSocketLike, PendingConnection> = new Map();
  private readonly sessions: Map<WebSocketLike, SessionConnection> = new Map();
  private extensionOnlyHandshakes = 0;
  private readonly socketIdentities: Map<WebSocketLike, WebSocketConnectionIdentity> = new Map();
  private readonly externalSessionsByKey: Map<string, SessionConnection> = new Map();
  private readonly serverId: string;
  private readonly daemonVersion: string;
  private readonly daemonRuntimeConfig: DaemonRuntimeConfig | undefined;
  private readonly downloadTokenStore: DownloadTokenStore;
  private readonly hoorseHome: string;
  private readonly auth: DaemonAuth | undefined;
  private readonly daemonConfigStore: DaemonConfigStore;
  private readonly pushNotifications: PushNotifications;
  private readonly e2eePublicKey: string | null;
  private readonly connectedClientsNotifier = new ConnectedClientsNotifier();
  private readonly connectedClients: ConnectedClientsSource = {
    list: (current) => this.listConnectedClients(current),
    observe: (listener) => this.connectedClientsNotifier.observe(listener),
  };

  private onLifecycleIntent!: ((intent: SessionLifecycleIntent) => void) | null;
  private applicationSocketLeaseInterval: ReturnType<typeof setInterval> | null = null;
  private readonly applicationSocketLease = new ApplicationSocketLease<WebSocketLike>();
  private connectionLifecycle: "accepting" | "stopping" = "accepting";
  constructor(
    logger: pino.Logger,
    serverId: string,
    downloadTokenStore: DownloadTokenStore,
    hoorseHome: string,
    daemonConfigStore: DaemonConfigStore,
    private readonly wsConfig: WebSocketServerConfig = {},
    auth?: DaemonAuth,
    daemonVersion?: string,
    onLifecycleIntent?: (intent: SessionLifecycleIntent) => void,
    daemonRuntimeConfig?: DaemonRuntimeConfig,
  ) {
    this.logger = logger.child({ module: "websocket-server" });
    this.serverId = serverId;
    if (!daemonVersion?.trim()) throw new MissingDaemonVersionError();
    this.daemonVersion = daemonVersion.trim();
    this.auth = auth;
    this.daemonRuntimeConfig = daemonRuntimeConfig;
    this.downloadTokenStore = downloadTokenStore;
    this.hoorseHome = hoorseHome;
    this.machineIcons = new MachineIconCache(hoorseHome);
    let machines: readonly string[] = [];
    this.usageCache = new UsageCache(join(hoorseHome, "usage-cache.sqlite"));
    if (wsConfig.opencodeBridge) wsConfig.opencodeBridge.usageCache = this.usageCache;
    this.openDesignQuota = new OpenDesignQuotaService(this.logger, this.usageCache);
    this.remoteMachines = new RemoteMachines({
      // Reread on each list, so an edit applies without a restart; a broken file keeps the last list.
      destinations: () => {
        try {
          machines = readPersistedConfig(hoorseHome).machines ?? [];
        } catch (err) {
          this.logger.warn({ err }, "Cannot read machines from config.json");
        }
        return machines;
      },
    });
    this.azureCosts = wsConfig.opencodeBridge
      ? new AzureCosts({
          cache: this.usageCache,
          providerBaseURLs: (providerIDs, signal) =>
            wsConfig.opencodeBridge!.providerBaseURLs(providerIDs, signal),
          // Debug, not warn: a warn becomes a problem-log entry, and an outage is one line here.
          onOutage: (message) => this.logger.debug(message),
        })
      : undefined;
    this.daemonConfigStore = daemonConfigStore;
    this.e2eePublicKey = wsConfig.e2eeKeyPair
      ? encodeDaemonPublicKey(wsConfig.e2eeKeyPair.publicKey)
      : null;
    this.onLifecycleIntent = onLifecycleIntent ?? null;
    this.pushNotifications = createPushNotifications({
      logger: this.logger.child({ module: "push" }),
      filePath: join(hoorseHome, "push-tokens.json"),
      expo: { accessToken: wsConfig.expoPushAccessToken, baseUrl: wsConfig.expoPushBaseUrl },
      opencode: wsConfig.opencodeBridge ? { bridge: wsConfig.opencodeBridge, serverId } : undefined,
      ...(wsConfig.pushAudience ? { audience: wsConfig.pushAudience } : {}),
    });
  }
  public readonly websocket: WebSocketHandler<PhysicalSocketData> = {
    open: (raw) => {
      const socket = new BunPhysicalSocket(raw);
      raw.data.socket = socket;
      if (raw.data.metadata.encrypted) this.acceptEncrypted(socket, raw.data.metadata);
      else void this.attachSocket(socket, raw.data.metadata);
    },
    message: (raw, data) => {
      raw.data.socket?.onMessage(data);
    },
    drain: (raw) => {
      raw.data.socket?.handleDrain();
    },
    close: (raw, code, reason) => {
      raw.data.metadata.releaseHandshake?.();
      raw.data.socket?.handleClose(code, reason);
    },
    error: (error, raw) => {
      raw.data.socket?.handleError(error);
    },
  };
  /** Upgrades `/ws`, or `/ws/e2ee` with `encrypted`, after the host and origin checks. */
  public upgrade(
    request: Request,
    server: Server<PhysicalSocketData>,
    options: { encrypted?: boolean; principalId?: string; extensionOnly?: boolean } = {},
  ): Response | undefined {
    if (options.encrypted && !this.wsConfig.e2eeKeyPair) {
      return new Response("Not found", { status: 404 });
    }
    const metadata: SocketRequestMetadata = {
      host: request.headers.get("host") ?? undefined,
      origin: request.headers.get("origin") ?? undefined,
      userAgent: request.headers.get("user-agent") ?? undefined,
      remoteAddress: server.requestIP(request)?.address,
      ...(options.encrypted ? { encrypted: true } : {}),
      ...(options.principalId ? { principalId: options.principalId } : {}),
    };
    const rejection = this.verifyWsUpgrade(
      metadata,
      this.wsConfig.getAllowedOrigins?.() ?? this.wsConfig.allowedOrigins ?? new Set(),
      this.wsConfig.getHostnames?.() ?? this.wsConfig.hostnames,
    );
    if (rejection) return rejection;
    return this.completeUpgrade(request, server, metadata, options.extensionOnly === true);
  }
  private completeUpgrade(
    request: Request,
    server: Server<PhysicalSocketData>,
    metadata: SocketRequestMetadata,
    extensionOnly: boolean,
  ): Response | undefined {
    if (extensionOnly) {
      if (this.extensionOnlyHandshakes >= MAX_EXTENSION_ONLY_HANDSHAKES) {
        this.logger.warn("Refused an upgrade while too many unadmitted device connections wait");
        return new Response("Try again later", { status: 503 });
      }
      metadata.extensionOnly = true;
      metadata.releaseHandshake = this.holdExtensionHandshake();
    }
    const protocol = extractWsBearerProtocol(
      request.headers.get("sec-websocket-protocol") ?? undefined,
    );
    if (
      server.upgrade(request, {
        data: { metadata },
        headers: protocol ? { "Sec-WebSocket-Protocol": protocol } : undefined,
      })
    )
      return;
    metadata.releaseHandshake?.();
    return new Response("WebSocket upgrade failed", { status: 400 });
  }
  private holdExtensionHandshake(): () => void {
    this.extensionOnlyHandshakes++;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.extensionOnlyHandshakes--;
    };
  }
  /** Closes every connection a principal holds: a Trustme device signed out from elsewhere. */
  public closePrincipal(principalId: string): void {
    for (const [ws, connection] of this.sessions) {
      if (connection.principalId === principalId)
        closeSocketQuietly(ws, WS_CLOSE_DAEMON_AUTH_FAILED, "Signed out");
    }
  }
  private acceptEncrypted(socket: BunPhysicalSocket, metadata: SocketRequestMetadata): void {
    const keyPair = this.wsConfig.e2eeKeyPair;
    if (!keyPair) {
      socket.close(WS_CLOSE_SERVER_SHUTDOWN, "Encrypted routes unavailable");
      return;
    }
    acceptEncryptedSocket(socket, {
      keyPair,
      timeoutMs: this.wsConfig.helloTimeoutMs ?? DEFAULT_HELLO_TIMEOUT_MS,
      logger: this.logger.child({
        route: "e2ee",
        ...(metadata.host ? { host: metadata.host } : {}),
        ...(metadata.remoteAddress ? { remoteAddress: metadata.remoteAddress } : {}),
      }),
      // Before hello, refuse what the plain route refuses by size, before spending a decryption.
      maxRecordBytes: (encrypted) =>
        this.pendingConnections.has(encrypted)
          ? sealedByteLength(MAX_PENDING_MESSAGE_BYTES)
          : Number.POSITIVE_INFINITY,
      onOpen: (encrypted) => void this.attachSocket(encrypted, metadata),
    });
  }
  private updateApplicationSocketLeaseInterval(): void {
    if (this.socketIdentities.size === 0 || this.connectionLifecycle !== "accepting") {
      if (this.applicationSocketLeaseInterval) clearInterval(this.applicationSocketLeaseInterval);
      this.applicationSocketLeaseInterval = null;
      return;
    }
    if (this.applicationSocketLeaseInterval) return;
    const interval = setInterval(() => {
      for (const ws of this.applicationSocketLease.listExpired()) {
        // A phone the OS suspended keeps its TCP socket open without pinging; the app reconnects
        // when it wakes, so reaping the socket is routine.
        this.closePhysicalSocket({
          ws,
          logMessage: "Closing physical WebSocket with expired application lease",
          level: "info",
        });
      }
    }, APPLICATION_SOCKET_LEASE_CHECK_INTERVAL_MS);
    this.applicationSocketLeaseInterval = interval;
    (interval as unknown as { unref?: () => void }).unref?.();
  }
  private verifyWsUpgrade(
    requestMetadata: SocketRequestMetadata,
    allowedOrigins: Set<string>,
    hostnames: HostnamesConfig | undefined,
  ): Response | null {
    if (this.connectionLifecycle !== "accepting") {
      return new Response("Server not ready", { status: 503 });
    }

    const origin = requestMetadata.origin;
    const requestHost = requestMetadata.host ?? null;
    if (requestHost && !isHostnameAllowed(requestHost, hostnames)) {
      this.logger.warn(
        { ...requestMetadata, host: requestHost },
        "Rejected connection from disallowed host",
      );
      return new Response("Host not allowed", { status: 403 });
    }
    const sameOrigin = isWebSocketSameOrigin(origin, requestHost);

    if (!origin || allowedOrigins.has("*") || allowedOrigins.has(origin) || sameOrigin) {
      return null;
    } else {
      this.originRejections.record(this.logger, origin);
      return new Response("Origin not allowed", { status: 403 });
    }
  }
  public prepareForShutdown(): void {
    this.connectionLifecycle = "stopping";
  }
  public async close(): Promise<void> {
    this.remoteMachines.close();
    this.usageCache.close();
    this.prepareForShutdown();
    this.connectedClientsNotifier.close();

    await this.pushNotifications.close();
    if (this.applicationSocketLeaseInterval) {
      clearInterval(this.applicationSocketLeaseInterval);
      this.applicationSocketLeaseInterval = null;
    }
    this.applicationSocketLease.clear();

    const uniqueConnections = new Set<SessionConnection>([
      ...this.sessions.values(),
      ...this.externalSessionsByKey.values(),
    ]);

    const pendingSockets = new Set<WebSocketLike>(this.pendingConnections.keys());
    for (const pending of this.pendingConnections.values()) {
      if (pending.helloTimeout) {
        clearTimeout(pending.helloTimeout);
        pending.helloTimeout = null;
      }
    }

    const cleanupPromises: Promise<void>[] = [];
    for (const connection of uniqueConnections) {
      if (connection.externalDisconnectCleanupTimeout) {
        clearTimeout(connection.externalDisconnectCleanupTimeout);
        connection.externalDisconnectCleanupTimeout = null;
      }

      cleanupPromises.push(Promise.resolve(connection.session.cleanup()));
      for (const ws of connection.sockets) cleanupPromises.push(closeSocketAndWait(ws));
    }

    for (const ws of pendingSockets) cleanupPromises.push(closeSocketAndWait(ws));

    await Promise.all(cleanupPromises);

    this.pendingConnections.clear();
    this.sessions.clear();
    this.socketIdentities.clear();
    this.externalSessionsByKey.clear();
  }
  private sendToClient(ws: WebSocketLike, message: WSOutboundMessage): void {
    this.sendMessageToSockets([ws], message, true);
  }
  private sendMessageToSockets(
    sockets: Iterable<WebSocketLike>,
    message: WSOutboundMessage,
    reportRejection = false,
  ): void {
    const prepared = this.prepareJsonDelivery(sockets, message, reportRejection);
    if (!prepared) return;
    for (const ws of prepared.sockets) {
      this.sendFrameToClient(ws, prepared.payload);
    }
  }
  private prepareJsonDelivery(
    sockets: Iterable<WebSocketLike>,
    message: WSOutboundMessage,
    reportRejection: boolean,
  ): { sockets: WebSocketLike[]; payload: string; bytes: number } | null {
    const writableSockets: WebSocketLike[] = [];
    for (const ws of sockets) {
      if (
        message.type === "session" &&
        this.sessions.get(ws)?.session.delivery.permits(ws, message.message) !== true
      ) {
        // A current socket receives session data only through its source-owned delivery proof.
        if (reportRejection)
          this.logger.warn(
            {
              messageType: message.message.type,
              status:
                message.message.type === "status" ? message.message.payload.status : undefined,
            },
            "ws_application_delivery_denied",
          );
        continue;
      }
      if (ws.readyState === 1) writableSockets.push(ws);
    }
    if (writableSockets.length === 0) {
      return null;
    }

    let payload: string;
    try {
      payload = JSON.stringify(message);
    } catch (err) {
      this.logger.warn({ err }, "ws_serialize_failed");
      return null;
    }

    const bytes = outboundFrameByteLength(payload);
    if (message.type === "session" && "payload" in message.message)
      recordResponseBytes(message.message.payload, bytes);
    return { sockets: writableSockets, payload, bytes };
  }
  private async sendMessageToClientAndWait(
    ws: WebSocketLike,
    message: WSOutboundMessage,
  ): Promise<void> {
    const prepared = this.prepareJsonDelivery([ws], message, true);
    if (!prepared) throw new Error("Source message delivery unavailable");
    try {
      const sent = await sendPhysicalFrameAndWait({ socket: ws, frame: prepared.payload });
      if (!sent) throw frameDropped();
    } catch (err) {
      this.logSendFailure(ws, err);
      throw err;
    }
  }
  private sendBinaryToClient(ws: WebSocketLike, frame: Uint8Array, reportRejection = true): void {
    if (!this.sessions.get(ws)?.session.delivery.permitsBinary(ws, frame)) {
      if (reportRejection)
        this.logger.warn({ bytes: frame.byteLength }, "ws_application_binary_delivery_denied");
      return;
    }
    this.sendFrameToClient(ws, frame);
  }
  private async sendBinaryToClientAndWait(ws: WebSocketLike, frame: Uint8Array): Promise<void> {
    if (!this.sessions.get(ws)?.session.delivery.permitsBinary(ws, frame)) {
      this.logger.warn({ bytes: frame.byteLength }, "ws_application_binary_delivery_denied");
      return;
    }
    try {
      const sent = await sendPhysicalFrameAndWait({ socket: ws, frame });
      if (!sent) throw frameDropped();
    } catch (err) {
      this.logSendFailure(ws, err);
      throw err;
    }
  }
  private sendFrameToClient(ws: WebSocketLike, frame: string | Uint8Array): void {
    try {
      sendPhysicalFrame({ socket: ws, frame });
    } catch (err) {
      this.logSendFailure(ws, err);
    }
  }
  private logSendFailure(ws: WebSocketLike, err: unknown): void {
    if (ws.readyState !== 1) {
      this.logger.debug("WebSocket closed before send completed");
      return;
    }
    // Bun dropped the frame at its backpressure limit. A client that stopped reading is cut off
    // on purpose, so this is info and never reaches the problem log Settings shows.
    if ((err as { code?: unknown }).code === FRAME_DROPPED) {
      this.closePhysicalSocket({
        ws,
        level: "info",
        logMessage: "Closed a slow client's connection at the outbound limit",
        logFields: {
          ...(ws instanceof BunPhysicalSocket ? { bufferedAmount: ws.bufferedAmount } : {}),
          maxBufferedBytes: MAX_PHYSICAL_SOCKET_BUFFERED_BYTES,
        },
      });
      return;
    }
    this.logger.warn({ err }, "ws_send_failed");
  }
  private closePhysicalSocket(params: ClosePhysicalSocketParams): void {
    const { ws, logMessage, logFields, level = "warn" } = params;
    this.applicationSocketLease.release(ws);
    if (ws.readyState !== 1) {
      return;
    }
    const identity = this.socketIdentities.get(ws);
    this.logger[level](
      {
        ...(identity ? toConnectionLogFields(identity) : {}),
        ...logFields,
      },
      logMessage,
    );
    try {
      // A close frame queues behind application data, so it cannot enforce a
      // hard memory cutoff. Production transports expose terminate().
      if (ws.terminate) {
        ws.terminate();
      } else {
        ws.close();
      }
    } catch (err) {
      this.logger.warn(
        { err, ...(identity ? toConnectionLogFields(identity) : {}) },
        "ws_close_failed",
      );
    }
  }
  private sendToConnection(connection: SessionConnection, message: WSOutboundMessage): void {
    this.sendMessageToSockets(connection.sockets, message);
  }
  private sendBinaryToConnection(connection: SessionConnection, frame: Uint8Array): void {
    for (const ws of connection.sockets) {
      this.sendBinaryToClient(ws, frame, false);
    }
  }
  private async attachSocket(
    ws: WebSocketLike,
    requestMetadata: SocketRequestMetadata = {},
  ): Promise<void> {
    if (this.connectionLifecycle !== "accepting") {
      closeSocketQuietly(ws, WS_CLOSE_SERVER_SHUTDOWN, "Server shutting down");
      return;
    }

    const identity = createWebSocketConnectionIdentity(requestMetadata);
    this.socketIdentities.set(ws, identity);
    const connectionLogger = this.logger.child(toConnectionLogFields(identity));

    const pending: PendingConnection = {
      connectionLogger,
      helloTimeout: null,
      identity,
      admission: null,
      ...(requestMetadata.principalId ? { principalId: requestMetadata.principalId } : {}),
      ...(requestMetadata.extensionOnly ? { extensionOnly: true } : {}),
      ...(requestMetadata.releaseHandshake
        ? { releaseHandshake: requestMetadata.releaseHandshake }
        : {}),
      authenticating: false,
      acceptedAt: performance.now(),
    };
    const helloTimeoutMs = this.wsConfig.helloTimeoutMs ?? DEFAULT_HELLO_TIMEOUT_MS;
    const timeout = setTimeout(() => {
      if (this.pendingConnections.get(ws) !== pending) {
        return;
      }
      pending.helloTimeout = null;
      this.pendingConnections.delete(ws);
      // A live client sends hello as soon as its socket opens, so this is an attempt the app
      // abandoned before the upgrade completed, or one whose path died mid-connect. Nothing on this
      // side is wrong, so it stays out of the problem log.
      pending.connectionLogger.info(
        { ...toConnectionLogFields(identity), timeoutMs: helloTimeoutMs },
        "Closing connection due to missing hello",
      );
      closeSocketQuietly(ws, WS_CLOSE_HELLO_TIMEOUT, "Hello timeout");
    }, helloTimeoutMs);
    pending.helloTimeout = timeout;
    (timeout as unknown as { unref?: () => void }).unref?.();

    this.pendingConnections.set(ws, pending);
    this.bindSocketHandlers(ws);
    this.updateApplicationSocketLeaseInterval();

    pending.connectionLogger.info(
      {
        ...toConnectionLogFields(identity),
        totalPendingConnections: this.pendingConnections.size,
      },
      "Client connected; awaiting hello",
    );
  }
  private createSessionConnection(params: {
    ws: WebSocketLike;
    clientId: string;
    hello: WSHelloMessage;
    path: ClientSocketPath;
    connectionLogger: pino.Logger;
    admission: SessionAdmission;
  }): SessionConnection {
    const { ws, clientId, hello, path, connectionLogger, admission } = params;
    let connection: SessionConnection | null = null;

    const session = this.createSocketSession({
      clientId,
      principalId: admission.principalId,
      permissions: admission.permissions,
      connectionLogger,
      onMessage: (msg) => {
        if (!connection) {
          return;
        }
        this.sendToConnection(connection, wrapSessionMessage(msg));
      },
      onMessageToSource: async (source, msg) => {
        if (!connection || !connection.sockets.has(source as WebSocketLike)) {
          throw new Error("Message source socket is no longer attached");
        }
        await this.sendMessageToClientAndWait(source as WebSocketLike, wrapSessionMessage(msg));
      },
      onBinaryMessage: (frame) => {
        if (!connection) {
          return;
        }
        this.sendBinaryToConnection(connection, frame);
      },
      onBinaryMessageToSource: async (source, frame) => {
        if (!connection || !connection.sockets.has(source as WebSocketLike)) {
          throw new Error("File transfer source socket is no longer attached");
        }
        await this.sendBinaryToClientAndWait(source as WebSocketLike, frame);
      },
      onLifecycleIntent: (intent) => {
        this.onLifecycleIntent?.(intent);
      },
    });

    connection = {
      session,
      principalId: admission.principalId,
      sessionKey: sessionConnectionKey(admission.principalId, clientId),
      clientId,
      diagnosticClientId: diagnosticClientId(clientId)!,
      clientType: hello.clientType,
      clientInfo: hello.clientInfo ?? null,
      check: hello.check === true,
      appVersion: hello.appVersion ?? null,
      connectedAt: Date.now(),
      lastPath: path,
      connectionLogger,
      sockets: new Set([ws]),
      externalDisconnectCleanupTimeout: null,
    };
    session.attachClientSource(ws);
    return connection;
  }
  private createSocketSession(options: SocketSessionOptions): Session {
    return new Session({
      machineIcons: this.machineIcons,
      remoteMachines: this.remoteMachines,
      openDesignQuota: this.openDesignQuota,
      azureCosts: this.azureCosts,
      opencodeBridge: this.wsConfig.opencodeBridge,
      ...(this.wsConfig.openCodeScope
        ? { opencodeScope: this.wsConfig.openCodeScope(options.principalId) }
        : {}),
      clientId: options.clientId,
      principalId: options.principalId,
      permissions: options.permissions,
      onMessage: options.onMessage,
      onMessageToSource: options.onMessageToSource,
      onBinaryMessage: options.onBinaryMessage,
      onBinaryMessageToSource: options.onBinaryMessageToSource,
      onLifecycleIntent: options.onLifecycleIntent,
      logger: options.connectionLogger.child({ module: "session" }),
      downloadTokenStore: this.downloadTokenStore,
      pushNotifications: this.pushNotifications,
      hoorseHome: this.hoorseHome,
      daemonConfigStore: this.daemonConfigStore,
      serverId: this.serverId,
      daemonVersion: this.daemonVersion,
      daemonRuntimeConfig: this.daemonRuntimeConfig,
      connectedClients: this.connectedClients,
    });
  }
  private listConnectedClients(current: Session) {
    return listConnectedClients(
      [...this.externalSessionsByKey.values()].map((connection) => {
        const latest = [...connection.sockets].at(-1);
        const identity = latest ? this.socketIdentities.get(latest) : undefined;
        return {
          id: connection.session.getSessionId(),
          current: connection.session === current,
          check: connection.check,
          clientType: connection.clientType,
          clientInfo: connection.clientInfo,
          appVersion: connection.appVersion,
          permissions: connection.session.getPermissions(),
          connectedAt: connection.connectedAt,
          sockets: connection.sockets.size,
          path: identity ? socketPath(identity) : connection.lastPath,
        };
      }),
    );
  }
  private clearPendingConnection(ws: WebSocketLike): PendingConnection | null {
    const pending = this.pendingConnections.get(ws);
    if (!pending) {
      return null;
    }
    if (pending.helloTimeout) {
      clearTimeout(pending.helloTimeout);
      pending.helloTimeout = null;
    }
    this.pendingConnections.delete(ws);
    return pending;
  }
  private async handleHello(params: {
    ws: WebSocketLike;
    message: WSHelloMessage;
    pending: PendingConnection;
  }): Promise<void> {
    const { ws, message, pending } = params;

    if (message.protocolVersion < WS_PROTOCOL_VERSION) {
      this.clearPendingConnection(ws);
      pending.connectionLogger.warn(
        {
          receivedProtocolVersion: message.protocolVersion,
          expectedProtocolVersion: WS_PROTOCOL_VERSION,
        },
        "Rejected hello due to protocol version mismatch",
      );
      await this.rejectHello(ws, "incompatible_protocol");
      return;
    }

    // The window covers the wait for hello, not the password check that follows it.
    if (pending.helloTimeout) {
      clearTimeout(pending.helloTimeout);
      pending.helloTimeout = null;
    }
    pending.authenticating = true;
    pending.helloAt = performance.now();
    if (!pending.admission && !(await this.admitPendingHello(ws, message, pending))) return;
    pending.admittedAt = performance.now();

    const clientId = message.clientId.trim();
    if (clientId.length === 0) {
      this.clearPendingConnection(ws);
      pending.connectionLogger.warn("Rejected hello with empty clientId");
      closeSocketQuietly(ws, WS_CLOSE_INVALID_HELLO, "Invalid hello");
      return;
    }

    this.clearPendingConnection(ws);
    let admitted = pending.admission;
    if (!admitted) throw new Error("Admitted hello has no session admission");
    if (message.sessionPermissions)
      admitted = {
        ...admitted,
        permissions: admitted.permissions.filter((permission) =>
          message.sessionPermissions!.includes(permission),
        ),
      };
    pending.admission = admitted;
    pending.identity.clientId = clientId;
    if (message.appVersion) {
      pending.identity.appVersion = message.appVersion;
    }
    const sessionKey = sessionConnectionKey(admitted.principalId, clientId);
    const existing = this.externalSessionsByKey.get(sessionKey);
    if (existing) {
      this.resumeSession({ ws, message, pending, existing });
      return;
    }

    const connectionLogger = pending.connectionLogger.child({ clientId });
    const connection = this.createSessionConnection({
      ws,
      clientId,
      hello: message,
      path: socketPath(pending.identity),
      connectionLogger,
      admission: admitted,
    });
    connection.permissionCeiling = message.sessionPermissions;
    this.sessions.set(ws, connection);
    this.externalSessionsByKey.set(sessionKey, connection);
    pending.identity.sessionId = connection.session.getSessionId();
    this.startTextCompression(ws, message);
    this.sendToClient(ws, this.createServerInfoMessage(connection.session));
    this.connectedClientsNotifier.notify();
    this.logConnected(connection.connectionLogger, pending, false);
  }
  /**
   * Text to an app that reads compressed frames goes out as those once its socket is admitted, so
   * an unadmitted socket costs what it did before. Other clients keep permessage-deflate as Bun
   * negotiates it. The encrypted route stays uncompressed: compressing before encryption would show
   * the relay how compressible each message is (docs/architecture.md#transport).
   */
  private startTextCompression(ws: WebSocketLike, hello: WSHelloMessage): void {
    if (!(ws instanceof BunPhysicalSocket)) return;
    if (!hello.compression?.includes(TEXT_COMPRESSION_ENCODING)) return;
    ws.compressText();
  }
  private logConnected(logger: pino.Logger, pending: PendingConnection, resumed: boolean): void {
    const helloAt = pending.helloAt ?? pending.acceptedAt;
    const timings = {
      helloWaitMs: helloAt - pending.acceptedAt,
      admissionMs: (pending.admittedAt ?? helloAt) - helloAt,
    };
    const fields = toConnectionLogFields(pending.identity);
    logger.info(
      {
        ...fields,
        resumed,
        totalSessions: this.sessions.size,
        helloWaitMs: Math.round(timings.helloWaitMs),
        admissionMs: Math.round(timings.admissionMs),
      },
      "Client connected via hello",
    );
    const slow = describeSlowConnect(timings);
    if (slow) logger[slow.level]({ ...fields, resumed, ...slow.fields }, "ws_slow_connect");
  }
  private handleHelloSafely(params: {
    ws: WebSocketLike;
    message: WSHelloMessage;
    pending: PendingConnection;
  }): Promise<void> {
    return this.handleHello(params).catch((error: unknown) => {
      try {
        this.handleRawMessageError({
          ws: params.ws,
          data: "",
          error,
          log: params.pending.connectionLogger,
        });
      } catch {
        // The error reporter must not turn a connection failure into a process failure.
      } finally {
        closeSocketQuietly(params.ws, WS_CLOSE_INVALID_HELLO, "Invalid hello");
      }
    });
  }
  private async admitPendingHello(
    ws: WebSocketLike,
    message: WSHelloMessage,
    pending: PendingConnection,
  ): Promise<boolean> {
    if (pending.admission) return true;
    if (pending.principalId) {
      // The upgrade carried a verified identity (docs/trustme.md#access): it stands in for the password.
      pending.admission = { principalId: pending.principalId, permissions: OWNER_PERMISSIONS };
      return true;
    }
    try {
      const resolved = await resolveSessionAdmission({
        credential: message.auth,
        passwordCheck: this.auth?.passwordCheck ?? null,
        localCredential: this.auth?.localCredential() ?? null,
        peer: pending.identity.remoteAddress ?? "local",
        ...(this.wsConfig.admitPassword ? { extensionPassword: this.wsConfig.admitPassword } : {}),
        ...(pending.extensionOnly ? { extensionOnly: true } : {}),
      });
      if ("rejection" in resolved) {
        logRejectedHello(pending, message, resolved.rejection);
        if (this.pendingConnections.get(ws) !== pending) return false;
        if (resolved.rejection === "busy") {
          // No hello.rejected frame: its reasons are fixed, and a client reconnects after a close.
          this.closePendingConnection(ws, WS_CLOSE_TRY_AGAIN_LATER, "Try again later");
          return false;
        }
        this.clearPendingConnection(ws);
        await this.rejectHello(ws, resolved.rejection);
        return false;
      }
      if (this.pendingConnections.get(ws) !== pending) return false;
      pending.admission = resolved.admission;
      pending.releaseHandshake?.();
      return true;
    } catch (error) {
      pending.connectionLogger.error({ err: error }, "Failed to resolve hello credential");
      if (this.pendingConnections.get(ws) === pending) {
        this.clearPendingConnection(ws);
        await this.rejectHello(ws, "incorrect_password");
      }
      return false;
    }
  }
  private async rejectHello(
    ws: WebSocketLike,
    reason: "password_required" | "incorrect_password" | "incompatible_protocol",
  ): Promise<void> {
    try {
      await ws.send(JSON.stringify({ type: "hello.rejected", reason, accepts: ["password"] }));
    } catch {
      // The socket can close before the rejection is sent.
    }
    const closeReason = {
      password_required: "Password required",
      incorrect_password: "Incorrect password",
      incompatible_protocol: "Incompatible protocol version",
    }[reason];
    closeSocketQuietly(
      ws,
      reason === "incompatible_protocol"
        ? WS_CLOSE_INCOMPATIBLE_PROTOCOL
        : WS_CLOSE_DAEMON_AUTH_FAILED,
      closeReason,
    );
  }
  private resumeSession(params: {
    ws: WebSocketLike;
    message: WSHelloMessage;
    pending: PendingConnection;
    existing: SessionConnection;
  }): void {
    const { ws, message, pending, existing } = params;
    if (existing.externalDisconnectCleanupTimeout) {
      clearTimeout(existing.externalDisconnectCleanupTimeout);
      existing.externalDisconnectCleanupTimeout = null;
    }
    existing.permissionCeiling = message.sessionPermissions;
    existing.session.setPermissions(pending.admission!.permissions);
    const newAppVersion = message.appVersion ?? null;
    if (newAppVersion && newAppVersion !== existing.appVersion) {
      existing.appVersion = newAppVersion;
    }
    existing.clientType = message.clientType;
    // A connection that was listed stays listed; a later hello can't hide it again.
    existing.check = existing.check && message.check === true;
    if (message.clientInfo) existing.clientInfo = message.clientInfo;
    existing.lastPath = socketPath(pending.identity);
    existing.session.attachClientSource(ws);
    existing.sockets.add(ws);
    this.sessions.set(ws, existing);
    pending.identity.sessionId = existing.session.getSessionId();
    this.startTextCompression(ws, message);
    this.sendToClient(ws, this.createServerInfoMessage(existing.session));
    this.connectedClientsNotifier.notify();
    this.logConnected(pending.connectionLogger, pending, true);
  }
  private buildServerInfoStatusPayload(session: Session): ServerInfoStatusPayload {
    return {
      status: "server_info",
      serverId: this.serverId,
      hostname: getHostName(),
      version: this.daemonVersion,
      permissions: session.getPermissions(),
      ...(this.e2eePublicKey ? { e2eePublicKey: this.e2eePublicKey } : {}),
    };
  }
  private createServerInfoMessage(session: Session): WSOutboundMessage {
    return {
      type: "session",
      message: {
        type: "status",
        payload: this.buildServerInfoStatusPayload(session),
      },
    };
  }
  private bindSocketHandlers(ws: WebSocketLike): void {
    ws.onMessage = (data) => this.handleRawMessage(ws, data);
    ws.onClose = (code, reason) => this.detachSocketSafely(ws, { code, reason });
    ws.onError = (error) => {
      const err = error instanceof Error ? error : new Error(String(error));
      const active = this.sessions.get(ws);
      const pending = this.pendingConnections.get(ws);
      const log = active?.connectionLogger ?? pending?.connectionLogger ?? this.logger;
      log.error({ err }, "Client error");
      this.detachSocketSafely(ws, { error: err });
    };
  }
  private detachSocketSafely(ws: WebSocketLike, details: SocketDetachDetails): void {
    void this.detachSocket(ws, details).catch((error: unknown) => {
      this.logger.error({ err: error }, "Failed to clean up a closed socket");
    });
  }
  private async detachSocket(ws: WebSocketLike, details: SocketDetachDetails): Promise<void> {
    const identity = this.socketIdentities.get(ws);
    const lastInboundAgeMs = this.applicationSocketLease.inboundAgeMs(ws);
    const socketAgeMs = identity ? Math.max(0, Date.now() - identity.openedAt) : null;
    this.socketIdentities.delete(ws);
    this.updateApplicationSocketLeaseInterval();

    this.applicationSocketLease.release(ws);
    const identityFields = identity ? toConnectionLogFields(identity) : {};
    const pending = this.clearPendingConnection(ws);
    if (pending) {
      pending.connectionLogger.info(
        {
          ...identityFields,
          code: details.code,
          reason: stringifyCloseReason(details.reason),
        },
        "Pending client disconnected",
      );
      return;
    }

    const connection = this.sessions.get(ws);
    if (!connection) {
      if (identity) {
        this.logger.info(
          {
            ...identityFields,
            code: details.code,
            reason: stringifyCloseReason(details.reason),
          },
          "Client socket closed without active session",
        );
      }
      return;
    }

    this.sessions.delete(ws);
    connection.sockets.delete(ws);
    connection.session.detachClientSource(ws);
    this.connectedClientsNotifier.notify();

    if (connection.sockets.size === 0) {
      if (connection.externalDisconnectCleanupTimeout) {
        clearTimeout(connection.externalDisconnectCleanupTimeout);
      }
      const reconnectGraceMs =
        this.wsConfig.sessionReconnectGraceMs ?? DEFAULT_SESSION_RECONNECT_GRACE_MS;
      const timeout = setTimeout(() => {
        if (connection.externalDisconnectCleanupTimeout !== timeout) {
          return;
        }
        connection.externalDisconnectCleanupTimeout = null;
        void this.cleanupConnection(connection, "Client disconnected (grace timeout)").catch(
          (error: unknown) => {
            connection.connectionLogger.error(
              { err: error },
              "Failed to clean up a closed session",
            );
          },
        );
      }, reconnectGraceMs);
      connection.externalDisconnectCleanupTimeout = timeout;

      connection.connectionLogger.info(
        {
          ...identityFields,
          code: details.code,
          reason: stringifyCloseReason(details.reason),
          reconnectGraceMs,
          lastInboundAgeMs,
          socketAgeMs,
        },
        "Client disconnected; waiting for reconnect",
      );
      return;
    }

    if (connection.sockets.size > 0) {
      connection.connectionLogger.info(
        {
          ...identityFields,
          remainingSockets: connection.sockets.size,
          code: details.code,
          reason: stringifyCloseReason(details.reason),
        },
        "Client socket disconnected; session remains attached",
      );
      return;
    }

    await this.cleanupConnection(connection, "Client disconnected");
  }
  private async cleanupConnection(
    connection: SessionConnection,
    logMessage: string,
  ): Promise<void> {
    if (connection.externalDisconnectCleanupTimeout) {
      clearTimeout(connection.externalDisconnectCleanupTimeout);
      connection.externalDisconnectCleanupTimeout = null;
    }

    for (const socket of connection.sockets) {
      this.sessions.delete(socket);
      this.socketIdentities.delete(socket);
    }
    this.updateApplicationSocketLeaseInterval();
    connection.sockets.clear();
    const existing = this.externalSessionsByKey.get(connection.sessionKey);
    if (existing === connection) {
      this.externalSessionsByKey.delete(connection.sessionKey);
    }

    connection.connectionLogger.trace(
      { clientId: connection.clientId, totalSessions: this.sessions.size },
      logMessage,
    );
    this.connectedClientsNotifier.notify();
    await connection.session.cleanup();
  }
  private handleInvalidInboundMessage(args: {
    ws: WebSocketLike;
    parsed: unknown;
    error: ArkErrors;
    activeConnection: SessionConnection | undefined;
    log: pino.Logger;
  }): void {
    const { ws, parsed, error, activeConnection, log } = args;
    const requestInfo = extractRequestInfoFromUnknownWsInbound(parsed);
    const isUnknownSchema =
      requestInfo?.requestId != null &&
      field(parsed, "type") === "session" &&
      !knownRequestTypes.has(requestInfo.requestType ?? "");
    if (isUnknownSchema && requestInfo?.requestId && requestInfo.requestId.length <= 256) {
      const message = retiredRequestMessage(requestInfo.requestType ?? "");
      if (message) {
        activeConnection?.session.delivery.protocolFailure(ws, {
          ...requestInfo,
          error: message,
          code: "unsupported",
        });
        return;
      }
    }
    const issues = summarizeIssues(error);

    // A request this daemon does not know is version skew, usually a newer app against a daemon not
    // yet updated: the app shows the mismatch and retries, so it is not a problem to retain. A
    // known request with a bad payload is a bug on one side.
    log[isUnknownSchema ? "info" : "warn"](
      {
        clientId: activeConnection?.clientId,
        requestId: requestInfo?.requestId,
        requestType: requestInfo?.requestType,
        ...issues,
      },
      "WS inbound message validation failed",
    );

    activeConnection?.session.delivery.protocolFailure(ws, {
      ...requestInfo,
      error: isUnknownSchema
        ? // Either side can be the older one: an old app asks for a removed request, or a new app
          // asks an old daemon for one it lacks.
          `Version mismatch: this daemon (v${this.daemonVersion}) does not know this request. Update the app or the daemon, whichever is older.`
        : `Invalid message: ${issues.issueCount} issues at ${issues.issuePaths.join(", ")}`,
      code: isUnknownSchema ? "unknown_schema" : "invalid_message",
    });
  }
  private maybeHandleBinaryFrame(params: {
    ws: WebSocketLike;
    buffer: Buffer;
    activeConnection: SessionConnection | undefined;
    log: pino.Logger;
  }): boolean {
    const { ws, buffer, activeConnection, log } = params;
    const asBytes = asUint8Array(buffer);
    if (!asBytes) {
      return false;
    }
    const decodedFrame = decodeBinaryFrame(asBytes);
    if (!decodedFrame) {
      return false;
    }
    if (!activeConnection) {
      log.warn("Rejected binary frame before hello");
      this.closePendingConnection(ws, WS_CLOSE_INVALID_HELLO, "Session message before hello");
      return true;
    }
    void Promise.resolve(activeConnection.session.handleBinaryFrame(decodedFrame, ws)).catch(
      (error: unknown) => {
        this.handleRawMessageError({
          ws,
          data: buffer,
          error,
          log: activeConnection.connectionLogger,
        });
      },
    );
    return true;
  }
  private handlePendingConnectionMessage(params: {
    ws: WebSocketLike;
    parsed: unknown;
    pendingConnection: PendingConnection;
  }): void {
    const { ws, parsed, pendingConnection } = params;
    const messageType = readMessageType(parsed);
    if (messageType !== "hello" || pendingConnection.authenticating) {
      pendingConnection.connectionLogger.warn(
        { messageType: messageType?.slice(0, 64) },
        "Rejected pending message before hello",
      );
      this.closePendingConnection(ws, WS_CLOSE_INVALID_HELLO, "Session message before hello");
      return;
    }

    const hello = WSHelloMessageSchema(parsed);
    if (hello instanceof type.errors) {
      pendingConnection.connectionLogger.warn(summarizeIssues(hello), "Rejected invalid hello");
      this.closePendingConnection(ws, WS_CLOSE_INVALID_HELLO, "Invalid hello");
      return;
    }
    void this.handleHelloSafely({ ws, message: hello, pending: pendingConnection });
  }
  private closePendingConnection(ws: WebSocketLike, code: number, reason: string): void {
    this.clearPendingConnection(ws);
    closeSocketQuietly(ws, code, reason);
  }
  private handleRawMessage(ws: WebSocketLike, data: Buffer | string): void {
    if (this.connectionLifecycle !== "accepting") {
      return;
    }

    this.applicationSocketLease.renew(ws);

    const activeConnection = this.sessions.get(ws);
    const pendingConnection = this.pendingConnections.get(ws);
    const log =
      activeConnection?.connectionLogger ?? pendingConnection?.connectionLogger ?? this.logger;

    if (pendingConnection) {
      const bytes = outboundFrameByteLength(data);
      if (bytes > MAX_PENDING_MESSAGE_BYTES) {
        pendingConnection.connectionLogger.warn(
          { bytes },
          "Rejected oversized message before hello",
        );
        this.closePendingConnection(ws, WS_CLOSE_MESSAGE_TOO_BIG, "Message too big");
        return;
      }
    }

    try {
      let parsed: unknown;
      if (typeof data === "string") {
        parsed = JSON.parse(data);
      } else {
        const binaryHandled = this.maybeHandleBinaryFrame({
          ws,
          buffer: data,
          activeConnection,
          log,
        });
        if (binaryHandled) {
          return;
        }
        parsed = JSON.parse(data.toString());
      }
      if (pendingConnection) {
        this.handlePendingConnectionMessage({ ws, parsed, pendingConnection });
        return;
      }

      const message = WSInboundMessageSchema(parsed);
      if (message instanceof type.errors) {
        this.handleInvalidInboundMessage({
          ws,
          parsed,
          error: message,
          activeConnection,
          log,
        });
        return;
      }

      if (message.type === "ping" && activeConnection) {
        this.applicationSocketLease.claim(ws);
        this.sendToClient(ws, { type: "pong" });
        return;
      }

      if (!activeConnection) {
        this.logger.error("No connection found for websocket");
        return;
      }

      if (message.type === "hello") {
        activeConnection.connectionLogger.warn("Received hello on active connection");
        closeSocketQuietly(ws, WS_CLOSE_INVALID_HELLO, "Unexpected hello");
        return;
      }

      if (message.type === "session") {
        void this.dispatchSessionMessage(ws, activeConnection, message).catch((error: unknown) => {
          this.handleRawMessageError({ ws, data, error, log: activeConnection.connectionLogger });
        });
      }
    } catch (error) {
      this.handleRawMessageError({ ws, data, error, log });
    }
  }
  private async dispatchSessionMessage(
    ws: WebSocketLike,
    activeConnection: SessionConnection,
    message: Extract<WSInboundMessage, { type: "session" }>,
  ): Promise<void> {
    if (activeConnection.check && !CHECK_REQUESTS.has(message.message.type)) {
      activeConnection.check = false;
      this.connectedClientsNotifier.notify();
    }
    const controlRpc = getControlRpcLogInfo(message.message);
    if (controlRpc) {
      const identity = this.socketIdentities.get(ws);
      let connectionFields: Record<string, unknown>;
      if (identity) {
        connectionFields = toConnectionLogFields(identity);
      } else {
        connectionFields = { clientId: activeConnection.clientId };
      }
      activeConnection.connectionLogger.debug(
        {
          ...connectionFields,
          ...controlRpc,
        },
        "ws_control_rpc_received",
      );
    }
    await trackSlowRequest({
      requestType: message.message.type,
      requestId:
        "requestId" in message.message && typeof message.message.requestId === "string"
          ? message.message.requestId
          : undefined,
      run: () => activeConnection.session.handleMessage(message.message, ws),
      report: (slow) => {
        const operation = slow.fields.requestType;
        const clientId = activeConnection.diagnosticClientId;
        const suppressed = this.allowSlowRequest({
          client: clientId,
          principal: activeConnection.principalId,
          operation,
          level: slow.level,
        });
        const { responseBytes, ...timings } = slow.fields;
        if (suppressed !== undefined)
          this.logger[slow.level](
            { ...timings, wireResponseBytes: responseBytes, clientId, suppressed },
            "ws_slow_request: " + operation,
          );
      },
    });
  }
  private handleRawMessageError(params: {
    ws: WebSocketLike;
    data: Buffer | string;
    error: unknown;
    log: pino.Logger;
  }): void {
    const { ws, data, error, log } = params;
    // Annotated, so ArkType's precompiler can tell no Type is read.
    const err: { name: string; message: string } =
      error instanceof Error ? error : new Error(String(error));
    // Inbound frames can contain hello.auth.password or session secrets.
    log.error({ errorName: err.name }, "Failed to parse/handle message");

    if (this.pendingConnections.has(ws)) {
      this.closePendingConnection(ws, WS_CLOSE_INVALID_HELLO, "Invalid hello");
      return;
    }

    const requestInfo = extractRequestInfoFromUnknownWsInbound(
      this.decodeRawMessagePayloadForError(data),
    );
    this.sessions.get(ws)?.session.delivery.protocolFailure(ws, {
      ...requestInfo,
      error: `Invalid message: ${err.message}`,
      code: "invalid_message",
    });
  }
  private decodeRawMessagePayloadForError(data: Buffer | string): unknown {
    try {
      return JSON.parse(bufferFromWsData(data).toString());
    } catch {
      return null;
    }
  }
}

interface SocketDetachDetails {
  code?: number;
  reason?: unknown;
  error?: Error;
}

function stringifyCloseReason(reason: unknown): string | null {
  if (typeof reason === "string") {
    return reason.length > 0 ? reason : null;
  }
  if (Buffer.isBuffer(reason)) {
    const text = reason.toString();
    return text.length > 0 ? text : null;
  }
  if (reason == null) {
    return null;
  }
  const text = String(reason);
  return text.length > 0 ? text : null;
}

function getControlRpcLogInfo(
  message: Extract<WSInboundMessage, { type: "session" }>["message"],
): { requestType: string; requestId: string; reason?: string } | null {
  if (message.type === "restart_server_request") {
    const reason = normalizeClientRestartRpcReason(message.reason);
    return {
      requestType: message.type,
      requestId: message.requestId,
      reason,
    };
  }
  return null;
}

function extractRequestInfoFromUnknownWsInbound(
  payload: unknown,
): { requestId: string; requestType?: string } | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const record = payload as {
    type?: unknown;
    requestId?: unknown;
    message?: unknown;
  };

  if (record.type === "session" && record.message && typeof record.message === "object") {
    const msg = record.message as { requestId?: unknown; type?: unknown };
    if (typeof msg.requestId === "string") {
      return {
        requestId: msg.requestId,
        ...(typeof msg.type === "string" ? { requestType: msg.type } : {}),
      };
    }
  }

  if (typeof record.requestId === "string") {
    return {
      requestId: record.requestId,
      ...(typeof record.type === "string" ? { requestType: record.type } : {}),
    };
  }

  return null;
}
