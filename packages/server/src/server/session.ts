import { nativeFolderList } from "./file-explorer/native-list.js";
import type { FileDeleteEnvironment } from "./file-explorer/trash.js";
import { MachineIconCache, MACHINE_ICON_RETRY } from "../machine/icons.js";
import { RemoteMachines } from "../machine/remote.js";
import type { OpenDesignQuotaService } from "../opendesign/service.js";
import { localMachine, MachineConnection } from "../machine/snapshot.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import {
  nativeFolderFind,
  ServerControlSession,
  type SessionLifecycleIntent,
} from "./session/server-control/server-control-session.js";

import { SessionDelivery, type OwnedSubscription } from "./session/owned-subscriptions/index.js";

import { type SessionInboundMessage, type SessionOutboundMessage } from "@hoorse/protocol/messages";

import type { BinaryFrame } from "@hoorse/protocol/binary-frames/index";
import type { DaemonConfigStore } from "./daemon-config-store.js";
import { FilesSession } from "./session/files/files-session.js";
import { DaemonSession, type DaemonRuntimeConfig } from "./session/daemon/daemon-session.js";
import { DownloadTokenStore } from "./file-download/token-store.js";
import type { PushNotifications } from "./push/index.js";
import type { Logger } from "./logger.js";
import { SessionAuthorization, type DaemonPermission } from "./authorization/index.js";
import type { OpenCodeBridge } from "../opencode/index.js";
import type { OpenCodeScope } from "../opencode/scope.js";
import type { OpenCodeInbound } from "@hoorse/protocol/opencode";
import type { ConnectedClient } from "@hoorse/protocol/connected-clients";
import { handleGitRequest } from "../git/service.js";

/** The daemon's live client sessions, for the Devices page. */
export interface ConnectedClientsSource {
  /** `current` marks the caller's own session in the list. */
  list(current: Session): ConnectedClient[];
  observe(listener: () => void): () => void;
}

export interface SessionOptions {
  machineIcons?: MachineIconCache;
  remoteMachines?: RemoteMachines;
  openDesignQuota?: OpenDesignQuotaService;
  opencodeBridge?: Pick<OpenCodeBridge, "call" | "detach" | "handle">;
  // What this client may see through the tunnel when the daemon serves several people; absent sees everything.
  opencodeScope?: OpenCodeScope;
  // The admitted person, which owns the client's push token and presence when the daemon serves several.
  principalId?: string;
  clientId: string;
  permissions?: readonly DaemonPermission[];
  onMessage: (msg: SessionOutboundMessage) => void;
  onMessageToSource?: (source: object, msg: SessionOutboundMessage) => void | Promise<void>;
  onBinaryMessage?: (frame: Uint8Array) => void | Promise<void>;
  onBinaryMessageToSource?: (source: object, frame: Uint8Array) => void | Promise<void>;
  onLifecycleIntent?: ((intent: SessionLifecycleIntent) => void) | null;
  logger: Logger;
  downloadTokenStore: DownloadTokenStore;
  pushNotifications: PushNotifications;
  hoorseHome: string;
  daemonConfigStore: DaemonConfigStore;
  serverId?: string;
  daemonVersion?: string;
  daemonRuntimeConfig?: DaemonRuntimeConfig;
  connectedClients?: ConnectedClientsSource;
  /** Files' Delete's Trash detection and runner; tests inject stand-ins. */
  fileDelete?: FileDeleteEnvironment;
}

function sessionRequestId(message: SessionInboundMessage): string | null {
  if ("requestId" in message && typeof message.requestId === "string") {
    return message.requestId;
  }
  return null;
}

type GitRequestMessage = Extract<SessionInboundMessage, { type: `git.${string}.request` }>;

function isGitRequest(message: SessionInboundMessage): message is GitRequestMessage {
  return message.type.startsWith("git.") && message.type.endsWith(".request");
}

export class Session {
  private readonly sessionId = crypto.randomUUID();
  private readonly authorization: SessionAuthorization;
  private readonly sessionLogger: Logger;
  private readonly onMessage: SessionOptions["onMessage"];
  private readonly onMessageToSource: SessionOptions["onMessageToSource"];
  private readonly onBinaryMessage: SessionOptions["onBinaryMessage"];
  private readonly onBinaryMessageToSource: SessionOptions["onBinaryMessageToSource"];
  private readonly filesSession: FilesSession;
  private readonly daemonSession: DaemonSession;
  private readonly serverControlSession: ServerControlSession;

  private readonly pushTokens = new Map<object, string>();
  private readonly pushSources = new Set<object>();
  // A logical client can have several physical or routed sockets, each with its own work.
  private readonly openCodeConnections = new Map<object, string>();
  private readonly machineIcons: MachineIconCache;
  private readonly machineConnections = new WeakMap<object, MachineConnection>();
  private readonly remoteMachines: RemoteMachines;
  private readonly openCodeSubscriptions = new Map<object, OwnedSubscription>();
  readonly delivery = new SessionDelivery(
    (source, message) => {
      if (!this.authorization.allowsOutbound(message)) return;
      if (this.onMessageToSource) return this.onMessageToSource(source, message);
      this.onMessage(message);
    },
    (source, frame) => {
      if (this.onBinaryMessageToSource) {
        return this.onBinaryMessageToSource(source, frame);
      }
      return this.emitBinary(frame);
    },
    (request, message) =>
      this.sessionLogger.warn(
        {
          requestType: request.type,
          messageType: message.type,
          status: message.type === "status" ? message.payload.status : undefined,
        },
        "Unrecognized reply contract; application delivery denied",
      ),
  );
  constructor(private readonly options: SessionOptions) {
    this.machineIcons = options.machineIcons ?? new MachineIconCache(options.hoorseHome);
    this.remoteMachines = options.remoteMachines ?? new RemoteMachines({ destinations: () => [] });
    this.authorization = new SessionAuthorization(options.permissions ?? OWNER_PERMISSIONS);
    this.sessionLogger = options.logger;
    this.onMessage = options.onMessage;
    const sendToSource = options.onMessageToSource;
    this.onMessageToSource = sendToSource
      ? (source, message) => this.observeSourceSend(() => sendToSource(source, message))
      : undefined;
    this.onBinaryMessage = options.onBinaryMessage;
    this.onBinaryMessageToSource = options.onBinaryMessageToSource;
    this.filesSession = new FilesSession({
      host: {
        emit: (msg, source) => this.emitForSource(msg, source),
        emitBinary: (frame, source) => this.emitBinaryForFileTransfer(frame, source),
        hasBinaryChannel: () => !!this.onBinaryMessage,
      },
      downloadTokenStore: options.downloadTokenStore,
      hoorseHome: options.hoorseHome,
      logger: this.sessionLogger,
      fileDelete: options.fileDelete,
      listFolder:
        options.opencodeBridge &&
        nativeFolderList(options.opencodeBridge, () => this.getPermissions()),
    });
    this.daemonSession = new DaemonSession({
      host: { emit: (msg) => this.emit(msg) },
      hoorseHome: options.hoorseHome,
      serverId: options.serverId,
      daemonVersion: options.daemonVersion,
      daemonRuntimeConfig: options.daemonRuntimeConfig,
      logger: this.sessionLogger,
      reloadConfig: () => options.daemonConfigStore.reload(),
    });
    this.serverControlSession = new ServerControlSession({
      host: { emit: (msg) => this.emit(msg) },
      clientId: options.clientId,
      onLifecycleIntent: options.onLifecycleIntent ?? null,
      sessionLogger: this.sessionLogger,
      findInFolder:
        options.opencodeBridge &&
        nativeFolderFind(options.opencodeBridge, () => this.getPermissions()),
    });
  }
  public async handleMessage(msg: SessionInboundMessage, source?: object): Promise<void> {
    return this.delivery.request(source, msg, () => this.handleRequest(msg, source));
  }
  private async handleRequest(msg: SessionInboundMessage, source?: object): Promise<void> {
    if (this.sessionLogger.isLevelEnabled("trace"))
      this.sessionLogger.trace(
        { messageType: msg.type, payloadBytes: JSON.stringify(msg).length },
        "session.inbound",
      );
    // A household member's connection is held to its own rules too (opencode/scope.ts, MemberRules).
    const held = this.options.opencodeScope?.member?.allowsRequest(msg) ?? true;
    const allowed = typeof held === "boolean" ? held : await held;
    if (!allowed || !this.authorization.allowsInbound(msg)) {
      const requestId = sessionRequestId(msg);
      if (requestId) {
        this.emit({
          type: "rpc_error",
          payload: {
            requestId,
            requestType: msg.type,
            error: `Session is not authorized for ${msg.type}`,
            code: "access_denied",
          },
        });
      }
      return;
    }
    try {
      await this.dispatchInboundMessage(msg, source);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.sessionLogger.error({ err }, "Error handling message");

      const requestId = sessionRequestId(msg);
      if (requestId !== null) {
        try {
          this.emit({
            type: "rpc_error",
            payload: {
              requestId,
              requestType: msg.type,
              error: `Request failed: ${err.message}`,
              code: "handler_error",
            },
          });
        } catch (emitError) {
          this.sessionLogger.error({ err: emitError }, "Failed to emit rpc_error");
        }
      }
    }
  }
  public setPermissions(permissions: readonly DaemonPermission[]): void {
    const previous = this.getPermissions();
    const next = new Set(permissions);
    const changed =
      previous.length !== next.size || previous.some((permission) => !next.has(permission));
    this.authorization.replacePermissions(permissions);
    if (!next.has("session.read")) {
      for (const source of this.pushSources) this.options.pushNotifications.detach(source);
      this.pushSources.clear();
    }
    if (changed) {
      for (const owner of this.openCodeSubscriptions.values())
        owner.emit({
          type: "opencode.events.gap",
          payload: {
            subscriptionId: owner.id,
            epoch: crypto.randomUUID(),
            reason: "permissions_changed",
          },
        });
      this.revokeOpenCode();
      void this.delivery
        .releaseFamily("daemon.clients")
        .catch((err) =>
          this.sessionLogger.error({ err }, "Failed to release connected clients subscription"),
        );
      void this.delivery
        .releaseFamily("opencode.events")
        .catch((err) =>
          this.sessionLogger.error({ err }, "Failed to release native subscriptions"),
        );
    }
  }
  public getPermissions(): DaemonPermission[] {
    return this.authorization.listPermissions();
  }
  private dispatchControlMessage(msg: SessionInboundMessage): Promise<void> | undefined {
    switch (msg.type) {
      case "restart_server_request":
        return this.serverControlSession.handleRestartServerRequest(msg.requestId, msg.reason);
      case "client_heartbeat":
        this.handleClientHeartbeat(msg);
        return undefined;
      case "ping": {
        const now = Date.now();
        this.emit({
          type: "pong",
          payload: {
            requestId: msg.requestId,
            clientSentAt: msg.clientSentAt,
            serverReceivedAt: now,
            serverSentAt: now,
          },
        });
        return undefined;
      }
      default:
        return undefined;
    }
  }
  private dispatchFileMessage(
    msg: SessionInboundMessage,
    source?: object,
  ): Promise<void> | undefined {
    switch (msg.type) {
      case "file_explorer_request":
        return this.filesSession.handleFileExplorerRequest(msg, source);
      case "fs.file.subscribe.request":
        return this.filesSession.handleFileSubscribeRequest(msg, this.delivery);
      case "fs.entry.create.request":
        return this.filesSession.handleFileEntryCreateRequest(msg);
      case "fs.entry.delete.request":
        return this.filesSession.handleFileEntryDeleteRequest(msg);
      case "file_download_token_request":
        return this.filesSession.handleFileDownloadTokenRequest(msg);
      case "file.upload.request":
        this.filesSession.handleFileUploadRequest(msg, this.delivery);
        return undefined;
      default:
        return undefined;
    }
  }
  public getSessionId(): string {
    return this.sessionId;
  }
  private emitBinary(frame: Uint8Array): void {
    if (!this.onBinaryMessage) {
      return;
    }
    try {
      void Promise.resolve(this.onBinaryMessage(frame)).catch((error) =>
        this.sessionLogger.error({ err: error }, "Failed to emit binary frame"),
      );
    } catch (error) {
      this.sessionLogger.error({ err: error }, "Failed to emit binary frame");
    }
  }
  private async emitBinaryForFileTransfer(frame: Uint8Array, source?: object): Promise<void> {
    if (source && this.onBinaryMessageToSource) {
      this.delivery.authorizeFileReply(frame, source);
      await this.onBinaryMessageToSource(source, frame);
      return;
    }
    this.emitBinary(frame);
  }

  private observeSourceSend(send: () => void | Promise<void>): Promise<void> {
    let pending: Promise<void>;
    try {
      pending = Promise.resolve(send());
    } catch (error) {
      pending = Promise.reject(error);
    }
    // The transport reports failures; awaited streams still receive the rejection.
    void pending.catch(() => undefined);
    return pending;
  }

  private emitForSource(msg: SessionOutboundMessage, source?: object): void {
    if (source && this.onMessageToSource) {
      msg = this.delivery.authorizeReply(msg, source);
      // observeSourceSend already handles the rejection; the transport reports send failures.
      void this.onMessageToSource(source, msg);
      return;
    }
    this.emit(msg);
  }
  attachClientSource(source: object): void {
    this.delivery.attach(source);
  }
  detachClientSource(source: object): void {
    this.detachOpenCode(source);
    this.machineConnections.delete(source);
    this.remoteMachines.release(source);
    void this.delivery
      .detach(source)
      .catch((err) => this.sessionLogger.error({ err }, "Failed to release source subscriptions"));
    this.pushTokens.delete(source);
    this.pushSources.delete(source);
    this.options.pushNotifications.detach(source);
  }
  private handleClientHeartbeat(
    msg: Extract<SessionInboundMessage, { type: "client_heartbeat" }>,
  ): void {
    const source = this.delivery.currentSource;
    if (source && this.authorization.allowsPermission("session.read")) {
      this.pushSources.add(source);
      this.options.pushNotifications.heartbeat(
        source,
        msg,
        async (message) => {
          if (!this.pushSources.has(source) || !this.authorization.allowsOutbound(message))
            return false;
          if (this.onMessageToSource) await this.onMessageToSource(source, message);
          else this.onMessage(message);
          return true;
        },
        this.options.principalId,
      );
    }
    const token = source ? this.pushTokens.get(source) : undefined;
    if (token) this.options.pushNotifications.renew(token, this.options.principalId);
  }
  private emit(msg: SessionOutboundMessage): void {
    if (!this.authorization.allowsOutbound(msg)) return;
    if (this.delivery.reply(msg)) return;
    this.onMessage(msg);
  }
  private dispatchDaemonMessage(msg: SessionInboundMessage): Promise<void> | undefined {
    if (isGitRequest(msg)) return this.handleGit(msg);
    switch (msg.type) {
      case "machine.snapshot.request":
      case "machine.icon.request":
        return this.handleMachine(msg);
      case "machine.list.request":
        return this.handleMachineList(msg.requestId);
      case "machine.remote.snapshot.request":
        return this.handleRemoteMachine(msg);
      case "usage.opendesign.get.request":
        return this.handleOpenDesignUsage(msg);
      case "daemon.clients.subscribe.request":
        return this.handleConnectedClients(msg.requestId);
      case "daemon.get_status.request":
        return this.daemonSession.handleGetStatusRequest(msg);
      case "daemon.config.reload.request":
        return this.daemonSession.handleConfigReloadRequest(msg);
      case "daemon.logs.list.request":
      case "daemon.logs.clear.request":
      case "daemon.logs.delete.request":
        return this.daemonSession.handleLogsRequest(msg);
    }
    return undefined;
  }
  private async handleMachine(
    msg: Extract<
      SessionInboundMessage,
      { type: "machine.snapshot.request" | "machine.icon.request" }
    >,
  ): Promise<void> {
    const owner = this.delivery.currentSource ?? this;
    let connection = this.machineConnections.get(owner);
    if (msg.type === "machine.icon.request") {
      const icon = connection ? await connection.icon(msg.key) : MACHINE_ICON_RETRY;
      this.emit({ type: "machine.icon.response", payload: { requestId: msg.requestId, ...icon } });
      return;
    }
    if (!connection) {
      connection = new MachineConnection(this.machineIcons);
      this.machineConnections.set(owner, connection);
    }
    const snapshot = await connection.snapshot(msg.sort);
    this.emit({
      type: "machine.snapshot.response",
      payload: { requestId: msg.requestId, snapshot },
    });
  }
  private async handleMachineList(requestId: string): Promise<void> {
    const machines = [localMachine(), ...(await this.remoteMachines.list())];
    this.emit({ type: "machine.list.response", payload: { requestId, machines } });
  }
  private async handleRemoteMachine(
    msg: Extract<SessionInboundMessage, { type: "machine.remote.snapshot.request" }>,
  ): Promise<void> {
    const owner = this.delivery.currentSource ?? this;
    const result = await this.remoteMachines.snapshot(msg.remote, owner, msg.sort);
    this.emit({
      type: "machine.remote.snapshot.response",
      payload: { requestId: msg.requestId, ...result },
    });
  }
  private async handleOpenDesignUsage(msg: {
    requestId: string;
    refresh?: boolean;
  }): Promise<void> {
    const reading = await this.options.openDesignQuota?.read(msg.refresh);
    const quota = reading?.kind === "ready" ? reading.quota : null;
    this.emit({
      type: "usage.opendesign.get.response",
      payload: { requestId: msg.requestId, quota },
    });
  }
  private async handleGit(msg: GitRequestMessage): Promise<void> {
    // Expected git refusals come back as the reply's error field, never as an rpc_error.
    const reply = await handleGitRequest(msg);
    this.emit(reply);
  }
  private async handleConnectedClients(requestId: string): Promise<void> {
    const clients = this.options.connectedClients;
    if (!clients) throw new Error("Connected clients are unavailable");
    // One list per socket: a repeat subscribe replaces the earlier one, as native events do.
    const source = this.delivery.currentSource;
    if (source)
      for (const previous of this.delivery.subscriptionIds(source, "daemon.clients"))
        await this.delivery.release(previous);
    let stop = () => {};
    const owner = this.delivery.begin("daemon.clients", undefined, () => stop());
    // Register before reading the snapshot. Full snapshots make a duplicate delivery harmless.
    stop = clients.observe(() =>
      owner.emit({
        type: "daemon.clients.changed",
        payload: { subscriptionId: owner.id, clients: clients.list(this) },
      }),
    );
    try {
      await owner.emitAndWait({
        type: "daemon.clients.subscribe.response",
        payload: { requestId, subscriptionId: owner.id, clients: clients.list(this) },
      });
    } catch (error) {
      await owner.release();
      throw error;
    }
  }
  private async dispatchInboundMessage(msg: SessionInboundMessage, source?: object): Promise<void> {
    if (
      msg.type === "opencode.call.request" ||
      msg.type === "opencode.call.cancel.request" ||
      msg.type === "opencode.events.subscribe.request"
    ) {
      await this.dispatchOpenCode(msg);
      return;
    }
    const files = this.dispatchFileMessage(msg, source);
    if (files) {
      await files;
      return;
    }
    const daemon = this.dispatchDaemonMessage(msg);
    if (daemon) {
      await daemon;
      return;
    }
    switch (msg.type) {
      case "subscription.release.request":
        await this.delivery.release(msg.subscriptionId);
        this.emit({
          type: "subscription.release.response",
          payload: { requestId: msg.requestId, subscriptionId: msg.subscriptionId },
        });
        return;
      case "get_daemon_config_request":
        this.emit({
          type: "get_daemon_config_response",
          payload: {
            requestId: msg.requestId,
            config: this.options.daemonConfigStore.get(),
          },
        });
        return;
      case "directory_suggestions_request":
        return this.serverControlSession.handleDirectorySuggestionsRequest(msg);
      case "register_push_token": {
        const current = this.delivery.currentSource;
        if (current) this.pushTokens.set(current, msg.token);
        // The device's own answer: a missing one is a no (an older app), and a heartbeat's renewal below leaves it.
        this.options.pushNotifications.renew(
          msg.token,
          this.options.principalId,
          msg.boardAlerts === true,
        );
        return;
      }
      case "push.unregister.request":
        this.options.pushNotifications.revoke(msg.token);
        for (const [socket, token] of this.pushTokens)
          if (token === msg.token) this.pushTokens.delete(socket);
        this.emit({ type: "push.unregister.response", payload: { requestId: msg.requestId } });
        return;
      default:
        await this.dispatchControlMessage(msg);
        return;
    }
  }
  async handleBinaryFrame(frame: BinaryFrame, source: object): Promise<void> {
    if (this.authorization.allowsPermission("files.write"))
      await this.filesSession.handleFileTransferFrame(frame.frame, source);
  }
  async cleanup(): Promise<void> {
    this.revokeOpenCode();
    for (const source of this.pushSources) this.options.pushNotifications.detach(source);
    this.pushSources.clear();
    await this.delivery.close();
    this.pushTokens.clear();
  }
  private detachOpenCode(source: object): void {
    const connectionID = this.openCodeConnections.get(source);
    if (!connectionID) return;
    this.openCodeConnections.delete(source);
    this.openCodeSubscriptions.delete(source);
    this.options.opencodeBridge?.detach(connectionID);
  }
  private revokeOpenCode(): void {
    for (const source of this.openCodeConnections.keys()) this.detachOpenCode(source);
  }
  private async dispatchOpenCode(message: OpenCodeInbound): Promise<void> {
    const bridge = this.options.opencodeBridge;
    const source = this.delivery.currentSource;
    if (!bridge || !source) throw new Error("OpenCode bridge is unavailable");
    let connectionID = this.openCodeConnections.get(source);
    if (!connectionID) {
      connectionID = crypto.randomUUID();
      this.openCodeConnections.set(source, connectionID);
    }
    const id = connectionID;
    if (message.type === "opencode.events.subscribe.request") {
      for (const previous of this.delivery.subscriptionIds(source, "opencode.events"))
        await this.delivery.release(previous);
      // A subscription has its own bridge lifetime, separate from this source's calls.
      const subscriptionConnectionID = crypto.randomUUID();
      const owner = this.delivery.begin("opencode.events", undefined, () => {
        if (this.openCodeSubscriptions.get(source) === owner)
          this.openCodeSubscriptions.delete(source);
        bridge.detach(subscriptionConnectionID);
      });
      this.openCodeSubscriptions.set(source, owner);
      try {
        await bridge.handle({
          connectionID: subscriptionConnectionID,
          permissions: this.getPermissions(),
          ...(this.options.opencodeScope ? { scope: this.options.opencodeScope } : {}),
          message,
          send: async (response) => {
            if (this.openCodeConnections.get(source) !== id || owner.signal.aborted) {
              bridge.detach(subscriptionConnectionID);
              if (response.type === "opencode.events.subscribe.response")
                this.emit({
                  type: "opencode.events.subscribe.response",
                  payload: {
                    requestId: message.requestId,
                    subscriptionId: null,
                    epoch: null,
                    error: {
                      code: "cancelled",
                      message: "The subscription was replaced or its permissions changed",
                    },
                  },
                });
              await owner.release();
              return;
            }
            if (
              response.type === "opencode.events.subscribe.response" &&
              !response.payload.subscriptionId
            ) {
              this.emit(response);
              await owner.release();
            } else await owner.emitAndWait(response);
          },
        });
      } catch (error) {
        await owner.release();
        throw error;
      }
      return;
    }
    await bridge.handle({
      connectionID,
      clientId: this.options.clientId,
      permissions: this.getPermissions(),
      ...(this.options.opencodeScope ? { scope: this.options.opencodeScope } : {}),
      message,
      send: (response) => {
        if (
          this.openCodeConnections.get(source) === id ||
          response.type === "opencode.call.cancel.response"
        )
          this.emit(response);
        else if (response.type === "opencode.call.response")
          this.emit({
            type: "opencode.call.response",
            payload: {
              requestId: message.requestId,
              status: 0,
              headers: {},
              body: { encoding: "empty" },
              error: { code: "cancelled", message: "The call's permissions changed" },
            },
          });
      },
    });
  }
}
