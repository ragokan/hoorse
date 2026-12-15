import type pino from "pino";
import { dirname, join } from "node:path";
import type { CompletionNotificationMessage } from "@hoorse/protocol/messages";

import { PushService, type ExpoPushOptions, type PushPayload } from "./push-service.js";
import { PushTokenStore } from "./token-store.js";
import { OpenCodePush, type OpenCodePushOptions, type PushHeartbeat } from "./opencode-push.js";

export type { PushPayload };

const PUSH_TOKEN_LEASE_MS = 48 * 60 * 60 * 1000;

export interface PushNotifications {
  renew(token: string): void;
  revoke(token: string): void;
  send(payload: PushPayload, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
  heartbeat(
    source: object,
    heartbeat: PushHeartbeat,
    send?: (message: CompletionNotificationMessage) => Promise<boolean>,
  ): void;
  detach(source: object): void;
}

export function createPushNotifications(options: {
  logger: pino.Logger;
  filePath: string;
  now?: () => number;
  deliver?: (tokens: string[], payload: PushPayload, signal?: AbortSignal) => Promise<void>;
  expo?: ExpoPushOptions;
  opencode?: Pick<OpenCodePushOptions, "bridge" | "serverId">;
}): PushNotifications {
  const now = options.now ?? Date.now;
  const store = new PushTokenStore(options.logger, options.filePath, now, PUSH_TOKEN_LEASE_MS);
  const service = new PushService(
    options.logger,
    (token) => store.revokeToken(token),
    options.expo,
  );
  async function sendToPhones(payload: PushPayload, signal?: AbortSignal): Promise<boolean> {
    const tokens = store.getActiveTokens();
    options.logger.info({ tokenCount: tokens.length }, "Sending push notification");
    if (tokens.length === 0) return false;
    if (!options.deliver) return service.sendPush(tokens, payload, signal);
    await options.deliver(tokens, payload, signal);
    return true;
  }

  const notifications: PushNotifications = {
    renew(token) {
      store.renewToken(token);
    },
    revoke(token) {
      store.revokeToken(token);
    },
    async send(payload, signal) {
      await sendToPhones(payload, signal);
    },
    async close() {
      await attention?.close();
    },
    heartbeat(source, heartbeat, send) {
      attention?.heartbeat(source, heartbeat, send);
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
        hasTokens: () => store.getActiveTokens().length > 0,
        pendingFile: join(dirname(options.filePath), "pending-completions.json"),
        observedFile: join(dirname(options.filePath), "observed-completions.json"),
      })
    : undefined;
  return notifications;
}
