import type { Logger } from "../logger.js";
import { dirname, join } from "node:path";
import type { CompletionNotificationMessage } from "@hoorse/protocol/messages";

import { PushService, type ExpoPushOptions, type PushPayload } from "./push-service.js";
import { PushTokenStore } from "./token-store.js";
import {
  OpenCodePush,
  type OpenCodePushOptions,
  type PushAudience,
  type PushHeartbeat,
} from "./opencode-push.js";

export type { PushAudience, PushPayload };

const PUSH_TOKEN_LEASE_MS = 48 * 60 * 60 * 1000;

export interface PushNotifications {
  /** `principal`: the person whose connection registered it, when the daemon serves several. */
  renew(token: string, principal?: string): void;
  revoke(token: string): void;
  send(payload: PushPayload, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
  heartbeat(
    source: object,
    heartbeat: PushHeartbeat,
    send?: (message: CompletionNotificationMessage) => Promise<boolean>,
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
  async function sendToPhones(
    payload: PushPayload,
    signal?: AbortSignal,
    allowed?: (principal: string | undefined) => boolean,
  ): Promise<boolean> {
    const tokens = store.getActiveTokens(allowed);
    options.logger.info({ tokenCount: tokens.length }, "Sending push notification");
    if (tokens.length === 0) return false;
    if (!options.deliver) return service.sendPush(tokens, payload, signal);
    await options.deliver(tokens, payload, signal);
    return true;
  }

  const notifications: PushNotifications = {
    renew(token, principal) {
      store.renewToken(token, principal);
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
    heartbeat(source, heartbeat, send, principal) {
      attention?.heartbeat(source, heartbeat, send, principal);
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
  return notifications;
}
