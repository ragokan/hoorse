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

import {
  type ServerInfoStatusPayload,
  type SessionInboundMessage,
  type SessionOutboundMessage,
} from "@hoorse/protocol/messages";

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
  /** Sends to the session's socket; rejects once the frame can't reach it. */
  send: (msg: SessionOutboundMessage) => void | Promise<void>;
  sendBinary?: (frame: Uint8Array) => Promise<void>;
  /** The client gave this push token up, on whichever of its sockets. */
  onPushTokenRemoved?: (token: string) => void;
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

/** One admitted socket and the work it asked for. A client's sockets each have their own. */
export class Session {
  private readonly authorization: SessionAuthorization;
  private readonly sessionLogger: Logger;
  private readonly filesSession: FilesSession;
  private readonly daemonSession: DaemonSession;
  private readonly serverControlSession: ServerControlSession;

  private pushToken: string | undefined;
  /** Daemon notifications answer no request: they wait until the socket has its `server_info`. */
  private greeted = false;
  /** Whether push knows this socket's presence. */
  private present = false;
  /** The bridge's name for this socket's calls; a permission change ends it and the next call makes another. */
  private openCodeConnection: string | undefined;
  private openCodeSubscription: OwnedSubscription | undefined;
  private readonly machineIcons: MachineIconCache;
  private machineConnection: MachineConnection | undefined;
  private readonly remoteMachines: RemoteMachines;
  readonly delivery: SessionDelivery;
  constructor(private readonly options: SessionOptions) {
    this.machineIcons = options.machineIcons ?? new MachineIconCache(options.hoorseHome);
    this.remoteMachines = options.remoteMachines ?? new RemoteMachines({ destinations: () => [] });
    this.authorization = new SessionAuthorization(options.permissions ?? OWNER_PERMISSIONS);
    this.sessionLogger = options.logger;
    this.delivery = new SessionDelivery(
      options.send,
      (message) => this.authorization.allowsOutbound(message),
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
    this.filesSession = new FilesSession({
      host: {
        emit: (msg) => this.emit(msg),
        emitRead: (msg) => void this.delivery.reply(msg),
        emitBinary: async (frame) => {
          if (this.delivery.closed)
            throw new Error("File transfer source socket is no longer attached");
          await options.sendBinary?.(frame);
        },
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
  /** Sends the hello's answer, the first message a socket gets. */
  greet(info: ServerInfoStatusPayload): void {
    this.greeted = true;
    // The transport reports failures.
    void Promise.resolve(this.options.send({ type: "status", payload: info })).catch(() => {});
  }
  public async handleMessage(msg: SessionInboundMessage): Promise<void> {
    return this.delivery.request(msg, () => this.handleRequest(msg));
  }
  private async handleRequest(msg: SessionInboundMessage): Promise<void> {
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
      await this.dispatchInboundMessage(msg);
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
    if (!next.has("session.read")) this.leavePush();
    if (changed) {
      const events = this.openCodeSubscription;
      events?.emit({
        type: "opencode.events.gap",
        payload: {
          subscriptionId: events.id,
          epoch: crypto.randomUUID(),
          reason: "permissions_changed",
        },
      });
      this.detachOpenCode();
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
  private dispatchFileMessage(msg: SessionInboundMessage): Promise<void> | undefined {
    switch (msg.type) {
      case "file_explorer_request":
        return this.filesSession.handleFileExplorerRequest(msg);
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
  /** The socket is gone: ends its work and its presence. */
  async close(): Promise<void> {
    this.detachOpenCode();
    this.remoteMachines.release(this);
    this.leavePush();
    this.pushToken = undefined;
    await this.delivery.close();
  }
  /** Stops renewing a token the client gave up on another of its sockets. */
  forgetPushToken(token: string): void {
    if (this.pushToken === token) this.pushToken = undefined;
  }
  private leavePush(): void {
    this.present = false;
    this.options.pushNotifications.detach(this);
  }
  private handleClientHeartbeat(
    msg: Extract<SessionInboundMessage, { type: "client_heartbeat" }>,
  ): void {
    const { pushNotifications, principalId } = this.options;
    if (this.authorization.allowsPermission("session.read")) {
      this.present = true;
      pushNotifications.heartbeat(
        this,
        msg,
        async (message) => {
          if (!this.present || !this.authorization.allowsOutbound(message)) return false;
          if (!this.greeted) throw new Error("The socket has not been greeted yet");
          await this.options.send(message);
          return true;
        },
        principalId,
      );
    }
    if (this.pushToken) pushNotifications.renew(this.pushToken, principalId);
  }
  private emit(msg: SessionOutboundMessage): void {
    if (this.authorization.allowsOutbound(msg)) this.delivery.reply(msg);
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
    if (msg.type === "machine.icon.request") {
      const icon = (await this.machineConnection?.icon(msg.key)) ?? MACHINE_ICON_RETRY;
      this.emit({ type: "machine.icon.response", payload: { requestId: msg.requestId, ...icon } });
      return;
    }
    this.machineConnection ??= new MachineConnection(this.machineIcons);
    const snapshot = await this.machineConnection.snapshot(msg.sort);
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
    const result = await this.remoteMachines.snapshot(msg.remote, this, msg.sort);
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
    for (const previous of this.delivery.subscriptionIds("daemon.clients"))
      await this.delivery.release(previous);
    let stop = () => {};
    const owner = this.delivery.begin("daemon.clients", () => stop());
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
  private async dispatchInboundMessage(msg: SessionInboundMessage): Promise<void> {
    if (
      msg.type === "opencode.call.request" ||
      msg.type === "opencode.call.cancel.request" ||
      msg.type === "opencode.events.subscribe.request"
    ) {
      await this.dispatchOpenCode(msg);
      return;
    }
    const files = this.dispatchFileMessage(msg);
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
        this.pushToken = msg.token;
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
        this.forgetPushToken(msg.token);
        this.options.onPushTokenRemoved?.(msg.token);
        this.emit({ type: "push.unregister.response", payload: { requestId: msg.requestId } });
        return;
      default:
        await this.dispatchControlMessage(msg);
        return;
    }
  }
  async handleBinaryFrame(frame: BinaryFrame): Promise<void> {
    if (this.authorization.allowsPermission("files.write"))
      await this.filesSession.handleFileTransferFrame(frame.frame);
  }
  private detachOpenCode(): void {
    const connectionID = this.openCodeConnection;
    if (!connectionID) return;
    this.openCodeConnection = undefined;
    this.openCodeSubscription = undefined;
    this.options.opencodeBridge?.detach(connectionID);
  }
  private async dispatchOpenCode(message: OpenCodeInbound): Promise<void> {
    const bridge = this.options.opencodeBridge;
    if (!bridge) throw new Error("OpenCode bridge is unavailable");
    const id = (this.openCodeConnection ??= crypto.randomUUID());
    if (message.type === "opencode.events.subscribe.request") {
      for (const previous of this.delivery.subscriptionIds("opencode.events"))
        await this.delivery.release(previous);
      // A subscription has its own bridge lifetime, separate from this socket's calls.
      const subscriptionConnectionID = crypto.randomUUID();
      const owner = this.delivery.begin("opencode.events", () => {
        if (this.openCodeSubscription === owner) this.openCodeSubscription = undefined;
        bridge.detach(subscriptionConnectionID);
      });
      this.openCodeSubscription = owner;
      try {
        await bridge.handle({
          connectionID: subscriptionConnectionID,
          permissions: this.getPermissions(),
          ...(this.options.opencodeScope ? { scope: this.options.opencodeScope } : {}),
          message,
          send: async (response) => {
            if (this.openCodeConnection !== id || owner.signal.aborted) {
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
      connectionID: id,
      clientId: this.options.clientId,
      permissions: this.getPermissions(),
      ...(this.options.opencodeScope ? { scope: this.options.opencodeScope } : {}),
      message,
      send: (response) => {
        if (this.openCodeConnection === id || response.type === "opencode.call.cancel.response")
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
