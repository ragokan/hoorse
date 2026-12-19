import type { Server } from "bun";
import { openCodeConnection } from "../opencode-service/index.js";
import { OpenCodeBridge, type OpenCodeBridgeOptions } from "../opencode/index.js";
import { openCodeRpcMethods } from "@hoorse/protocol/opencode-rpc-methods";
import {
  MAX_PHYSICAL_SOCKET_BUFFERED_BYTES,
  type PhysicalSocketData,
} from "./websocket/physical-socket.js";
import { MAX_WEBSOCKET_MESSAGE_BYTES } from "@hoorse/protocol/websocket-message-limit";
import { DEFAULT_DAEMON_PORT } from "@hoorse/protocol/daemon-endpoints";
import { finishHttpResponse } from "./http-response.js";
import { constants, existsSync, unlinkSync } from "fs";
import { open } from "fs/promises";
import { networkInterfaces } from "node:os";
import { getHostName } from "./host-name.js";
import {
  createAutoListeners,
  type AutoListeners,
  type AutoListenersOptions,
} from "./listen/auto-listeners.js";
import {
  listNetworkAddresses,
  reachableAddresses,
  type NetworkAddress,
} from "./listen/network-addresses.js";
import type { Logger } from "./logger.js";
import { HoorseWebSocketServer } from "./websocket-server.js";
import type { FileDeleteEnvironment } from "./file-explorer/trash.js";
import { DownloadTokenStore } from "./file-download/token-store.js";
import {
  daemonHostnamesProblem,
  daemonSettingsProblem,
  daemonStartProblem,
} from "@hoorse/protocol/daemon-start-check";
import {
  formatListenTarget,
  parseListenString,
  type ListenTarget,
} from "@hoorse/protocol/listen-address";
import { E2EE_WS_PATH, encodeDaemonPublicKey, type E2eeKeyPair } from "@hoorse/client/e2ee";
import { loadOrCreateE2eeKey } from "./e2ee-key.js";
import { formatAttachmentContentDisposition } from "./file-download/content-disposition.js";
import { fileIdentity } from "./file-explorer/service.js";
import { DaemonConfigStore, type MutableDaemonConfig } from "./daemon-config-store.js";
import { resolveReloadableConfig, type ResolvedDaemonSettings } from "./config.js";
import { cliIdentity, type CliIdentity } from "./cli-identity.js";
import type { DaemonListenAddress } from "./session/daemon/daemon-session.js";

import { getOrCreateServerId } from "./server-id.js";
import { resolveDaemonVersion } from "./daemon-version.js";
import { DaemonProblemStore } from "./problem-log/store.js";
import { type PersistedConfig } from "./persisted-config.js";
import { isEncryptedOnlyHost, isHostnameAllowed, type HostnamesConfig } from "./hostnames.js";
import {
  createDaemonPasswordCheck,
  requireHttpBearer,
  type DaemonAuth,
  type DaemonAuthConfig,
} from "./auth.js";
import { deleteLocalCredential, writeLocalCredential } from "./local-credential.js";
import type { DaemonExtension } from "./extension.js";
import type { SessionLifecycleIntent as DaemonLifecycleIntent } from "./session/server-control/server-control-session.js";

const DOWNLOAD_OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW;

function contentTypeEssence(request: Request): string | undefined {
  return request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
}

export type { DaemonLifecycleIntent };

export interface HoorseDaemonConfig {
  listen: string;
  hoorseHome: string;
  daemonVersion?: string;

  corsAllowedOrigins: string[];
  hostnames?: HostnamesConfig;
  /** Host values that may only open `/ws/e2ee`; see docs/security.md#encrypted-routes. */
  encryptedHostnames?: string[];

  auth?: DaemonAuthConfig;

  allowNetworkWithoutPassword?: boolean;
  expoPushAccessToken?: string;

  expoPushBaseUrl?: string;

  helloTimeoutMs?: number;

  sessionReconnectGraceMs?: number;

  downloadTokenTtlMs?: number;

  log?: PersistedConfig["log"];
  opencode?: PersistedConfig["opencode"];
  onLifecycleIntent?: (intent: DaemonLifecycleIntent) => void;

  configReload?: {
    env: NodeJS.ProcessEnv;
    overrideControlledPaths: string[];
    startupPersisted: PersistedConfig;
  };
}

export interface HoorseDaemon {
  config: HoorseDaemonConfig;
  start(): Promise<void>;
  stop(): Promise<void>;
  getListenTarget(): ListenTarget | null;
  getServerId(): string;
}

export interface HoorseDaemonDependencies {
  opencodeDiscovery?: { environment?: NodeJS.ProcessEnv; port?: number };
  opencodeBridge?: OpenCodeBridgeOptions;
  problemLog?: DaemonProblemStore;
  autoListen?: Pick<AutoListenersOptions, "readInterfaces" | "schedule">;
  httpIdleTimeoutSeconds?: number;
  /**
   * The binary the daemon runs as, which its refusals name. The daemon reads it from its own
   * executable; an in-process test passes the one it plays.
   */
  identity?: CliIdentity;
  /** What a multi-person build adds (extension.ts); the daemon process passes the installed one. */
  extension?: DaemonExtension;
  /** Files' Delete's Trash detection and runner; tests inject stand-ins. */
  fileDelete?: FileDeleteEnvironment;
}

function publicKeyOf(keyPair: E2eeKeyPair | null): string | null {
  return keyPair ? encodeDaemonPublicKey(keyPair.publicKey) : null;
}

function scopeOption(extension: DaemonExtension | undefined) {
  const scope = extension?.openCodeScope?.bind(extension);
  const audience = extension?.pushAudience?.bind(extension);
  const admitPassword = extension?.admitPassword?.bind(extension);
  return {
    ...(scope ? { openCodeScope: scope } : {}),
    ...(audience ? { pushAudience: audience } : {}),
    ...(admitPassword ? { admitPassword } : {}),
  };
}

function resolveReloadEnv(config: HoorseDaemonConfig): NodeJS.ProcessEnv {
  return config.configReload?.env ?? process.env;
}

function createInitialMutableDaemonConfig(config: ResolvedDaemonSettings): MutableDaemonConfig {
  return { hostnames: config.hostnames, cors: { allowedOrigins: config.corsAllowedOrigins } };
}

export async function createHoorseDaemon(
  config: HoorseDaemonConfig,
  rootLogger: Logger,
  dependencies: HoorseDaemonDependencies = {},
): Promise<HoorseDaemon> {
  // Refuse before anything is created or listens, as the desktop does before it starts a daemon.
  const reader = {
    cli: (dependencies.identity ?? cliIdentity()).name,
    hoorseHome: config.hoorseHome,
  };
  const protection = {
    hasPassword: !!config.auth?.password,
    allowNetworkWithoutPassword: config.allowNetworkWithoutPassword === true,
  };
  const refusal = daemonStartProblem(
    {
      listen: config.listen,
      hostnames: config.hostnames,
      encryptedHostnames: config.encryptedHostnames,
      ...protection,
    },
    reader,
  );
  if (refusal) throw new Error(refusal);
  const encryptedHostnames = config.encryptedHostnames ?? [];
  const listenTarget = parseListenString(config.listen);
  if (
    process.env.NODE_ENV === "test" &&
    listenTarget.type !== "socket" &&
    listenTarget.port === DEFAULT_DAEMON_PORT
  ) {
    throw new Error(
      `Refusing to listen on the default daemon port ${DEFAULT_DAEMON_PORT} in a test`,
    );
  }
  const logger = rootLogger.child({ module: "bootstrap" });
  const extension = dependencies.extension;
  const daemonVersion = config.daemonVersion ?? resolveDaemonVersion();
  const problemLog =
    dependencies.problemLog ?? new DaemonProblemStore({ hoorseHome: config.hoorseHome });
  const daemonConfigStore = new DaemonConfigStore(
    config.hoorseHome,
    createInitialMutableDaemonConfig(config),
    logger,
    {
      startupPersisted: config.configReload?.startupPersisted,
      reloadSource: {
        resolve: (persisted) => {
          const settings = resolveReloadableConfig(persisted, { env: resolveReloadEnv(config) });
          // The running daemon's password and opt-in decide what it applies: both change only on
          // restart. A refused reload applies nothing; config.json keeps the edit.
          const now = { ...protection, hostnames: settings.hostnames };
          const refused =
            daemonSettingsProblem({
              ...now,
              encryptedHostnames: persisted.daemon?.encryptedHostnames,
            }) ?? daemonHostnamesProblem(now, reader);
          if (refused) throw new Error(`${refused} The daemon keeps its current configuration.`);
          return {
            mutable: createInitialMutableDaemonConfig(settings),
            overrideControlledPaths: settings.overrideControlledPaths,
            reloadablePaths: settings.reloadablePaths,
          };
        },
      },
    },
  );
  const serverId = getOrCreateServerId(config.hoorseHome, { logger });
  let e2eeKeyPair: E2eeKeyPair | null = null;
  try {
    e2eeKeyPair = await loadOrCreateE2eeKey(config.hoorseHome, logger);
  } catch (error) {
    // Pinned apps keep their primary route; only the encrypted backup stops working.
    logger.error({ err: error }, "Encrypted routes are off: the daemon key file is unusable");
  }
  const downloadTokenTtlMs = config.downloadTokenTtlMs ?? 60000;

  const downloadTokenStore = new DownloadTokenStore({
    ttlMs: downloadTokenTtlMs,
  });

  let httpServer: Server<PhysicalSocketData> | null = null;
  let autoListeners: AutoListeners | null = null;
  let boundListenTarget: ListenTarget | null = null;

  let configuredHostnames = config.hostnames;
  daemonConfigStore.onFieldChange("hostnames", () => {
    configuredHostnames = daemonConfigStore.get().hostnames;
  });
  let wsServer: HoorseWebSocketServer | null = null;
  let openCodeBridge: OpenCodeBridge | undefined;

  const fixedAllowedOrigins = [
    ...(listenTarget.type === "tcp"
      ? [
          `http://${listenTarget.host}:${listenTarget.port}`,
          `http://localhost:${listenTarget.port}`,
          `http://127.0.0.1:${listenTarget.port}`,
        ]
      : []),
    ...(listenTarget.type === "auto"
      ? [`http://localhost:${listenTarget.port}`, `http://127.0.0.1:${listenTarget.port}`]
      : []),
  ];
  const allowedOrigins = new Set([...config.corsAllowedOrigins, ...fixedAllowedOrigins]);
  daemonConfigStore.onFieldChange("cors.allowedOrigins", () => {
    allowedOrigins.clear();
    const configured = daemonConfigStore.get().cors?.allowedOrigins ?? [];
    for (const origin of [...configured, ...fixedAllowedOrigins]) {
      allowedOrigins.add(origin);
    }
  });

  let localCredential: string | null = null;
  const passwordHash = config.auth?.password;
  const daemonAuth: DaemonAuth = {
    passwordCheck: passwordHash ? createDaemonPasswordCheck(passwordHash) : null,
    localCredential: () => localCredential,
  };

  const handleFileDownload = async (request: Request): Promise<Response> => {
    const tokens = new URL(request.url).searchParams.getAll("token");
    const token = tokens.length === 1 ? tokens[0]?.trim() : null;
    if (!token) return Response.json({ error: "Missing download token" }, { status: 400 });
    const entry = downloadTokenStore.consumeToken(token);
    if (!entry) return Response.json({ error: "Invalid or expired token" }, { status: 403 });

    let fileHandle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      fileHandle = await open(entry.absolutePath, DOWNLOAD_OPEN_FLAGS);
      const fileStats = await fileHandle.stat({ bigint: true });
      // O_NOFOLLOW covers only the last component: a folder on the path swapped for a symlink
      // after the token was issued opens another file, which has another identity.
      if (!fileStats.isFile() || fileIdentity(fileStats) !== entry.fileId) {
        return Response.json({ error: "File not found" }, { status: 404 });
      }
      // Keep the descriptor through completion/cancellation. Reopening the token path with
      // Bun.file(path) would serve whatever the path names by then.
      const headers = {
        "Content-Type": entry.mimeType,
        "Content-Disposition": formatAttachmentContentDisposition(entry.fileName),
        "Content-Length": fileStats.size.toString(),
      };
      // Bun strips Content-Length on HEAD when a stream body is attached.
      if (request.method === "HEAD") return new Response(null, { headers });
      const response = new Response(Bun.file(fileHandle.fd), { headers });
      const handle = fileHandle;
      const result = finishHttpResponse(response, request.signal, () => handle.close());
      fileHandle = null;
      return result;
    } catch (err) {
      logger.error({ err }, "Failed to download file");
      return Response.json({ error: "File not found" }, { status: 404 });
    } finally {
      // Closing the file after its response was decided; nothing waits on the outcome.
      await fileHandle?.close().catch(() => undefined);
    }
  };

  // An extension may name who an upgrade comes from (extension.ts); that person needs no password.
  async function upgradeSocket(
    request: Request,
    server: Server<PhysicalSocketData>,
    route: { encrypted: boolean; encryptedHost: boolean },
  ): Promise<Response | undefined> {
    if (!wsServer) return new Response("Server not ready", { status: 503 });
    const who = (await extension?.identify?.(request, route.encryptedHost)) ?? {};
    if (who instanceof Response) return who;
    return wsServer.upgrade(request, server, route.encrypted ? { encrypted: true, ...who } : who);
  }

  function isE2eePath(pathname: string): boolean {
    return pathname === E2EE_WS_PATH || (extension?.e2eePaths?.includes(pathname) ?? false);
  }

  async function extensionAnswer(
    request: Request,
    server: Server<PhysicalSocketData>,
    upgrade: boolean,
    encryptedHost: boolean,
  ) {
    if (upgrade || !extension?.http) return undefined;
    return extension.http(request, encryptedHost, server.requestIP(request)?.address);
  }

  async function handleHttpRequest(
    request: Request,
    server: Server<PhysicalSocketData>,
  ): Promise<Response | undefined> {
    let url: URL;
    try {
      // Bun builds the URL from the Host header, so a malformed Host makes it invalid.
      url = new URL(request.url);
    } catch {
      return Response.json({ error: "Invalid Host header" }, { status: 400 });
    }
    const host = request.headers.get("host") ?? undefined;
    if (listenTarget.type !== "socket" && !isHostnameAllowed(host, configuredHostnames)) {
      return Response.json({ error: "Invalid Host header" }, { status: 403 });
    }
    const websocketUpgrade = request.headers.get("upgrade")?.toLowerCase() === "websocket";
    const encryptedHost = isEncryptedOnlyHost(host, encryptedHostnames);
    if (isE2eePath(url.pathname) && websocketUpgrade)
      return upgradeSocket(request, server, { encrypted: true, encryptedHost });
    const answered = await extensionAnswer(request, server, websocketUpgrade, encryptedHost);
    if (answered) return answered;
    // A client that lost its encrypted route config must not fall back to plaintext here.
    if (encryptedHost) {
      logger.info(
        { path: url.pathname, upgrade: websocketUpgrade },
        "Refused a plain request for an encrypted hostname",
      );
      return Response.json(
        { error: "This hostname serves only the encrypted route" },
        { status: 403 },
      );
    }
    if (url.pathname === "/ws" && websocketUpgrade)
      return upgradeSocket(request, server, { encrypted: false, encryptedHost: false });
    const headers = new Headers();
    const origin = request.headers.get("origin");
    if (origin && (allowedOrigins.has("*") || allowedOrigins.has(origin))) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
      headers.set("Access-Control-Allow-Credentials", "true");
      headers.set("Vary", "Origin");
    }
    const peer = server.requestIP(request)?.address ?? "local";
    const respond = async (): Promise<Response> => {
      if (request.method === "OPTIONS") return new Response(null, { status: 204 });
      const rejected = await requireHttpBearer({
        request,
        auth: daemonAuth,
        peer,
        onReject: (context) => {
          // A probe or a deploy check sends no password and is expected to be refused. A wrong one
          // is a misconfigured client or someone guessing, and stays in the problem log.
          if (context.throttled) {
            logger.warn(context, "Refused HTTP request while too many password checks wait");
          } else if (context.hasCredentials) {
            logger.warn(context, "Rejected HTTP request with invalid daemon password");
          } else {
            logger.info(context, "Rejected HTTP request without a daemon password");
          }
        },
      });
      if (rejected) return rejected;
      if (contentTypeEssence(request) === "application/json" && request.body) {
        try {
          await request.json();
        } catch {
          return Response.json({ error: "Invalid JSON" }, { status: 400 });
        }
      }
      if (
        url.pathname === "/api/health" &&
        (request.method === "GET" || request.method === "HEAD")
      ) {
        return Response.json({ status: "ok", timestamp: new Date().toISOString() });
      }
      if (
        url.pathname === "/api/status" &&
        (request.method === "GET" || request.method === "HEAD")
      ) {
        return Response.json({
          status: "server_info",
          serverId,
          hostname: getHostName(),
          version: daemonVersion,
          listen: formatListenTarget(boundListenTarget ?? listenTarget),
        });
      }
      if (
        url.pathname === "/api/files/download" &&
        (request.method === "GET" || request.method === "HEAD")
      ) {
        server.timeout(request, 0);
        return handleFileDownload(request);
      }
      return new Response("Not found", { status: 404 });
    };
    try {
      const response = await respond();
      for (const [name, value] of headers) response.headers.set(name, value);
      return response;
    } catch (err) {
      logger.error({ err }, "HTTP request failed");
      return Response.json({ error: "Internal server error" }, { status: 500, headers });
    }
  }

  // Every listener, one per address in auto mode, serves the same routes through these handlers.
  const serve = (
    address: { hostname: string; port: number } | { unix: string },
  ): Server<PhysicalSocketData> =>
    Bun.serve<PhysicalSocketData>({
      // Production mode is Bun 1.5's default; this keeps it under --hot and --watch, so no request
      // ever gets a development error page.
      development: false,
      // Bun 1.4 turned SO_REUSEPORT on with development: false. A second daemon could then share
      // this address and take half its connections, so the bind stays exclusive.
      ...("unix" in address
        ? address
        : { ...address, idleTimeout: dependencies.httpIdleTimeoutSeconds ?? 60, reusePort: false }),
      // Slow downloads disable this per request below.
      maxRequestBodySize: 100 * 1024,
      fetch: handleHttpRequest,
      websocket: {
        // Shared contexts reset per message and avoid retaining a compressor per client.
        perMessageDeflate: true,
        open: (socket) => wsServer!.websocket.open!(socket),
        message: (socket, data) => {
          // Annotated, so ArkType's precompiler can tell no Type is read.
          const handlers: {
            message?: (...args: [typeof socket, typeof data]) => void | Promise<void>;
          } = wsServer!.websocket;
          return handlers.message!(socket, data);
        },
        close: (socket, code, reason) => wsServer!.websocket.close!(socket, code, reason),
        drain: (socket) => wsServer!.websocket.drain!(socket),
        error: (error, socket) => wsServer!.websocket.error!(error, socket),
        maxPayloadLength: MAX_WEBSOCKET_MESSAGE_BYTES,
        backpressureLimit: MAX_PHYSICAL_SOCKET_BUFFERED_BYTES,
        closeOnBackpressureLimit: true,
        // Application leases own liveness; sockets without a lease may stay idle.
        idleTimeout: 0,
      },
    });

  const listenAddresses = (): DaemonListenAddress[] => {
    const bound = boundListenTarget;
    if (!bound || bound.type !== "tcp") return [];
    let entries: NetworkAddress[];
    if (autoListeners) {
      entries = autoListeners.addresses();
    } else {
      let machine: NetworkAddress[] = [];
      try {
        machine = listNetworkAddresses(networkInterfaces());
      } catch (error) {
        logger.warn({ err: error }, "Could not read network interfaces");
      }
      entries = reachableAddresses(bound.host, machine);
    }
    return entries.map((entry) => ({
      address: entry.address,
      port: bound.port,
      kind: entry.kind,
      interface: entry.interface,
    }));
  };

  // Auto mode reports its loopback listener as the bound target: local clients connect there.
  const bindListeners = (): Exclude<ListenTarget, { type: "auto" }> => {
    if (listenTarget.type === "auto") {
      autoListeners = createAutoListeners({
        port: listenTarget.port,
        readInterfaces: dependencies.autoListen?.readInterfaces ?? networkInterfaces,
        schedule: dependencies.autoListen?.schedule,
        bind: (hostname, port) => serve({ hostname, port }),
        logger,
      });
      return { type: "tcp", host: "127.0.0.1", port: autoListeners.start() };
    }
    if (listenTarget.type === "tcp") {
      httpServer = serve({ hostname: listenTarget.host, port: listenTarget.port });
      return { ...listenTarget, port: httpServer.port! };
    }
    httpServer = serve({ unix: listenTarget.path });
    return listenTarget;
  };

  // A failed start and stop() release the same things in the same order.
  const teardown = async () => {
    localCredential = null;
    await deleteLocalCredential(config.hoorseHome);
    await extension?.stop?.();
    await wsServer?.close();
    await openCodeBridge?.close();
    await httpServer?.stop(true);
    await autoListeners?.stop();
  };
  const start = async () => {
    try {
      localCredential = await writeLocalCredential(config.hoorseHome);
      if (listenTarget.type === "socket" && existsSync(listenTarget.path))
        unlinkSync(listenTarget.path);
      boundListenTarget = bindListeners();
      const serviceConfig = config.opencode?.service;
      const discoveryOverrides = dependencies.opencodeDiscovery ?? {};
      const nativeEnvironment = discoveryOverrides.environment ?? process.env;
      const connection = openCodeConnection(
        serviceConfig,
        nativeEnvironment,
        discoveryOverrides.port,
      );
      openCodeBridge = new OpenCodeBridge({
        logger: rootLogger.child({ module: "opencode" }),
        ...connection,
        ...dependencies.opencodeBridge,
        rpcMethods: openCodeRpcMethods,
        protectedPaths: [config.hoorseHome, ...(dependencies.opencodeBridge?.protectedPaths ?? [])],
      });
      await extension?.start?.({
        hoorseHome: config.hoorseHome,
        serverId,
        daemonVersion,
        e2eePublicKey: publicKeyOf(e2eeKeyPair),
        bridge: openCodeBridge,
        logger: rootLogger.child({ module: "extension" }),
        disconnect: (principalId) => wsServer?.closePrincipal(principalId),
      });
      wsServer = new HoorseWebSocketServer(
        logger,
        serverId,
        downloadTokenStore,
        config.hoorseHome,
        daemonConfigStore,
        {
          e2eeKeyPair,
          getAllowedOrigins: () => allowedOrigins,
          opencodeBridge: openCodeBridge,
          getHostnames: () => configuredHostnames,
          expoPushAccessToken: config.expoPushAccessToken,
          expoPushBaseUrl: config.expoPushBaseUrl,
          helloTimeoutMs: config.helloTimeoutMs,
          sessionReconnectGraceMs: config.sessionReconnectGraceMs,
          fileDelete: dependencies.fileDelete,
          ...scopeOption(extension),
        },
        daemonAuth,
        daemonVersion,
        config.onLifecycleIntent,
        {
          listen: formatListenTarget(boundListenTarget),
          addresses: listenAddresses,
          passwordRequired: !!config.auth?.password,
          problemLog,
        },
      );
    } catch (error) {
      await teardown();
      problemLog.close();
      throw error;
    }
  };
  const stop = async () => {
    wsServer?.prepareForShutdown();
    await teardown();
    if (listenTarget.type === "socket" && existsSync(listenTarget.path))
      unlinkSync(listenTarget.path);
    problemLog.close();
  };
  return {
    config,
    start,
    stop,
    getListenTarget: () => boundListenTarget,
    getServerId: () => serverId,
  };
}
