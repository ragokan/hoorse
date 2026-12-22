import type { Logger } from "../logger.js";
import { dirname, join } from "node:path";

import { BoardAlerts, readBoardMine } from "./board-alerts.js";
import { PushService, type ExpoPushOptions, type PushPayload } from "./push-service.js";
import { PushTokenStore } from "./token-store.js";
import {
  OpenCodePush,
  type OpenCodePushOptions,
  type DesktopMessage,
  type PushAudience,
  type PushHeartbeat,
} from "./opencode-push.js";

export type { PushAudience, PushPayload };

/** How long a device keeps its notifications after it last connected. */
const PUSH_TOKEN_LEASE_MS = 30 * 24 * 60 * 60 * 1000;

export interface PushNotifications {
  /**
   * `principal`: the person whose connection registered it, when the daemon serves several.
   * `boardAlerts`: whether the device asked for the Board's alerts; left out, the earlier answer stands.
   */
  renew(token: string, principal?: string, boardAlerts?: boolean): void;
  revoke(token: string): void;
  send(payload: PushPayload, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
  heartbeat(
    source: object,
    heartbeat: PushHeartbeat,
    send?: (message: DesktopMessage) => Promise<boolean>,
    principal?: string,
  ): void;
  detach(source: object): void;
}

export function createPushNotifications(options: {
  logger: Logger;
  filePath: string;
  now?: () => number;
  deliver?: (tokens: string[], payload: PushPayload, signal?: AbortSignal) => Promise<void>;
  expo?: ExpoPushOptions;
  opencode?: Pick<OpenCodePushOptions, "bridge" | "serverId">;
  /** Who may hear about each session; absent, every device hears about everything. */
  audience?: PushAudience;
}): PushNotifications {
  const now = options.now ?? Date.now;
  const store = new PushTokenStore(options.logger, options.filePath, now, PUSH_TOKEN_LEASE_MS);
  const service = new PushService(
    options.logger,
    (token) => store.revokeToken(token),
    options.expo,
  );
  async function deliver(
    tokens: string[],
    payload: PushPayload,
    signal?: AbortSignal,
  ): Promise<boolean> {
    options.logger.info({ tokenCount: tokens.length }, "Sending push notification");
    if (tokens.length === 0) return false;
    if (!options.deliver) return service.sendPush(tokens, payload, signal);
    await options.deliver(tokens, payload, signal);
    return true;
  }
  function sendToPhones(
    payload: PushPayload,
    signal?: AbortSignal,
    allowed?: (principal: string | undefined) => boolean,
  ): Promise<boolean> {
    return deliver(store.getActiveTokens(allowed), payload, signal);
  }

  const notifications: PushNotifications = {
    renew(token, principal, boardAlerts) {
      store.renewToken(token, principal, boardAlerts);
      board?.wake();
    },
    revoke(token) {
      store.revokeToken(token);
    },
    async send(payload, signal) {
      await sendToPhones(payload, signal);
    },
    async close() {
      await board?.close();
      await attention?.close();
    },
    heartbeat(source, heartbeat, send, principal) {
      attention?.heartbeat(source, heartbeat, send, principal);
      if (heartbeat.boardNotifications) board?.wake();
    },
    detach(source) {
      attention?.detach(source);
    },
  };
  const attention = options.opencode
    ? new OpenCodePush({
        ...options.opencode,
        logger: options.logger,
        send: sendToPhones,
        now,
        hasTokens: (allowed) => store.getActiveTokens(allowed).length > 0,
        ...(options.audience ? { audience: options.audience } : {}),
        pendingFile: join(dirname(options.filePath), "pending-completions.json"),
        observedFile: join(dirname(options.filePath), "observed-completions.json"),
      })
    : undefined;
  // The Board's alerts read My work through the plugin, so they need the same bridge. A daemon with an
  // audience serves several people, and the Board is the owner's: it has no alerts there.
  const board =
    options.opencode && !options.audience
      ? new BoardAlerts({
          logger: options.logger,
          serverId: options.opencode.serverId,
          file: join(dirname(options.filePath), "board-alerts.json"),
          now,
          read: readBoardMine(options.opencode.bridge),
          presences: () => attention?.clientPresences() ?? [],
          hasPhones: () => store.getBoardAlertTokens().length > 0,
          sendPhones: (payload, signal) => deliver(store.getBoardAlertTokens(), payload, signal),
          forget: (source) => attention?.detach(source),
        })
      : undefined;
  // Tokens kept from before a restart may already have asked for alerts.
  board?.wake();
  return notifications;
}
