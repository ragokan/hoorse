import type { Logger } from "../../logger.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "@hoorse/protocol/messages";
import { getPidLockInfo } from "../../pid-lock.js";
import type { DaemonConfigReloadResult } from "../../daemon-config-store.js";
import type { DaemonGetStatusResponse } from "@hoorse/protocol/messages";
import type { DaemonProblemStore } from "../../problem-log/store.js";
import { getErrorMessage } from "@hoorse/protocol/error-utils";

export type DaemonListenAddress = NonNullable<
  DaemonGetStatusResponse["payload"]["addresses"]
>[number];

export interface DaemonRuntimeConfig {
  listen: string | null;
  worktreesRoot?: string;
  /** Where the daemon accepts direct connections now; interfaces change while it runs. */
  addresses?: () => DaemonListenAddress[];
  /** Whether a client must send the daemon password to connect. */
  passwordRequired?: boolean;
  problemLog?: DaemonProblemStore;
}

export interface DaemonSessionHost {
  emit(msg: SessionOutboundMessage): void;
}

export interface DaemonSessionOptions {
  host: DaemonSessionHost;
  hoorseHome: string;
  serverId: string | undefined;
  daemonVersion: string | undefined;
  daemonRuntimeConfig: DaemonRuntimeConfig | undefined;
  logger: Logger;
  reloadConfig: () => Promise<DaemonConfigReloadResult>;
}

export class DaemonSession {
  private readonly host: DaemonSessionHost;
  private readonly hoorseHome: string;
  private readonly serverId: string | undefined;
  private readonly daemonVersion: string | undefined;
  private readonly daemonRuntimeConfig: DaemonRuntimeConfig | undefined;
  private readonly logger: Logger;
  private readonly reloadConfig: () => Promise<DaemonConfigReloadResult>;

  constructor(options: DaemonSessionOptions) {
    this.host = options.host;
    this.hoorseHome = options.hoorseHome;
    this.serverId = options.serverId;
    this.daemonVersion = options.daemonVersion;
    this.daemonRuntimeConfig = options.daemonRuntimeConfig;
    this.logger = options.logger;
    this.reloadConfig = options.reloadConfig;
  }

  async handleGetStatusRequest(
    msg: Extract<SessionInboundMessage, { type: "daemon.get_status.request" }>,
  ): Promise<void> {
    const identity = () => ({
      requestId: msg.requestId,
      serverId: this.serverId ?? "",
      version: this.daemonVersion ?? null,
      pid: process.pid,
      nodePath: process.execPath,
    });
    try {
      const pidInfo = await getPidLockInfo(this.hoorseHome);
      this.host.emit({
        type: "daemon.get_status.response",
        payload: {
          ...identity(),
          startedAt: pidInfo?.startedAt ?? null,
          listen: this.daemonRuntimeConfig?.listen ?? null,
          ...(this.daemonRuntimeConfig?.addresses
            ? { addresses: this.daemonRuntimeConfig.addresses() }
            : {}),
          ...(this.daemonRuntimeConfig?.passwordRequired !== undefined
            ? { passwordRequired: this.daemonRuntimeConfig.passwordRequired }
            : {}),
        },
      });
    } catch (error) {
      this.logger.error({ err: error }, "Failed to handle daemon status request");
      this.host.emit({
        type: "daemon.get_status.response",
        payload: { ...identity(), startedAt: null, listen: null },
      });
    }
  }

  handleLogsRequest(
    msg: Extract<
      SessionInboundMessage,
      {
        type:
          | "daemon.logs.list.request"
          | "daemon.logs.delete.request"
          | "daemon.logs.clear.request";
      }
    >,
  ): undefined {
    const problemLog = this.daemonRuntimeConfig?.problemLog;
    if (!problemLog) {
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: "This daemon keeps no problem log",
          code: "handler_error",
        },
      });
      return undefined;
    }
    if (msg.type === "daemon.logs.list.request") {
      this.host.emit({
        type: "daemon.logs.list.response",
        payload: { requestId: msg.requestId, ...problemLog.list() },
      });
      return undefined;
    }
    if (msg.type === "daemon.logs.delete.request") {
      this.host.emit({
        type: "daemon.logs.delete.response",
        payload: { requestId: msg.requestId, deleted: problemLog.delete(msg.log, msg.ids) },
      });
      return undefined;
    }
    problemLog.clear(msg.log);
    this.host.emit({ type: "daemon.logs.clear.response", payload: { requestId: msg.requestId } });
    return undefined;
  }

  async handleConfigReloadRequest(
    msg: Extract<SessionInboundMessage, { type: "daemon.config.reload.request" }>,
  ): Promise<void> {
    try {
      this.host.emit({
        type: "daemon.config.reload.response",
        payload: { requestId: msg.requestId, ...(await this.reloadConfig()) },
      });
    } catch (error) {
      this.logger.error({ err: error }, "Failed to reload daemon config");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: getErrorMessage(error),
          code: "handler_error",
        },
      });
    }
  }
}
