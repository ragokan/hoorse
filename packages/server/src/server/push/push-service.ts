import "@hoorse/protocol/arktype.config";
import type pino from "pino";
import { type } from "arktype";

export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

export interface ExpoPushOptions {
  baseUrl?: string;
  timeoutMs?: number;
  /** Expo access token. Required once enhanced push security is on for the project. */
  accessToken?: string;
}

interface ExpoPushMessage {
  to: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  sound?: "default";
  priority: "high";
}

const ExpoTicketDetails = type({ "+": "ignore", "error?": "string" }).narrow(
  (details, ctx) => !Array.isArray(details) || ctx.mustBe("an object"),
);
const ExpoTicketSchema = type({
  status: "string",
  "message?": "string",
  "details?": ExpoTicketDetails,
});
type ExpoTicket = typeof ExpoTicketSchema.infer;

const ExpoTicketsResponseSchema = type({ data: [ExpoTicketSchema, "[]"] });

const ExpoRequestError = type({ code: "string", "message?": "string" });
type ExpoRequestError = typeof ExpoRequestError.infer;
const ExpoRequestErrorsResponseSchema = type({ errors: [ExpoRequestError, "[]"] });

const EXPO_BASE_URL = "https://exp.host";
const EXPO_PUSH_PATH = "/--/api/v2/push/send";
const MAX_BATCH_SIZE = 100;

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function redactPushTokens(
  text: string | undefined,
  messages: ExpoPushMessage[],
): string | undefined {
  if (text === undefined) return;
  let redacted = text.replace(/\b(?:ExponentPushToken|ExpoPushToken)\[[^\]\r\n]*\]/g, "[redacted]");
  for (const { to } of messages) {
    if (to) redacted = redacted.replaceAll(to, "[redacted]");
  }
  return redacted;
}

export class PushService {
  private readonly logger: pino.Logger;
  private readonly revokeToken: (token: string) => void;
  private readonly pushUrl: string;
  private readonly accessToken: string | undefined;
  private readonly timeoutMs: number;

  constructor(
    logger: pino.Logger,
    revokeToken: (token: string) => void,
    options: ExpoPushOptions = {},
  ) {
    this.logger = logger.child({ component: "push-service" });
    this.revokeToken = revokeToken;
    this.pushUrl = `${options.baseUrl ?? EXPO_BASE_URL}${EXPO_PUSH_PATH}`;
    this.accessToken = options.accessToken;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  /** True when Expo accepted a ticket for at least one device. */
  async sendPush(tokens: string[], payload: PushPayload, signal?: AbortSignal): Promise<boolean> {
    if (tokens.length === 0) {
      return false;
    }

    const messages: ExpoPushMessage[] = tokens.map((token) => ({
      to: token,
      title: payload.title,
      body: payload.body,
      data: payload.data,
      sound: "default",
      priority: "high",
    }));

    const accepted = await Promise.all(
      chunk(messages, MAX_BATCH_SIZE).map((batch) => this.sendBatch(batch, signal)),
    );
    return accepted.some(Boolean);
  }

  private async sendBatch(messages: ExpoPushMessage[], signal?: AbortSignal): Promise<boolean> {
    try {
      const response = await fetch(this.pushUrl, {
        method: "POST",
        headers: this.buildHeaders(),
        body: JSON.stringify(messages),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)])
          : AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        this.logger.error(
          {
            status: response.status,
            statusText: redactPushTokens(response.statusText, messages),
            errors: (await readRequestErrors(response)).map(({ code, message }) => ({
              code: redactPushTokens(code, messages),
              message: redactPushTokens(message, messages),
            })),
          },
          "Expo push API error",
        );
        return false;
      }

      const result = ExpoTicketsResponseSchema(await response.json());
      if (result instanceof type.errors) {
        const issues = result.issues.map(({ code, path, message }) => ({ code, path, message }));
        this.logger.error({ issues }, "Unexpected Expo push response");
        return false;
      }
      return this.handleTickets(messages, result.data);
    } catch (error) {
      if (!signal?.aborted) this.logger.error({ err: error }, "Failed to send push notifications");
      return false;
    }
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (this.accessToken) {
      headers.Authorization = `Bearer ${this.accessToken}`;
    }
    return headers;
  }

  private handleTickets(messages: ExpoPushMessage[], tickets: ExpoTicket[]): boolean {
    if (tickets.length !== messages.length) {
      this.logger.warn(
        { messages: messages.length, tickets: tickets.length },
        "Expo returned a different number of tickets than messages",
      );
    }

    let accepted = false;
    for (let i = 0; i < Math.min(tickets.length, messages.length); i++) {
      const ticket = tickets[i];
      const message = messages[i];

      if (ticket.status === "ok") accepted = true;
      if (ticket.status === "error") {
        this.logger.error(
          {
            message: redactPushTokens(ticket.message, messages),
            code: redactPushTokens(ticket.details?.error, messages),
          },
          "Expo push ticket error",
        );

        if (
          ticket.details?.error === "DeviceNotRegistered" ||
          ticket.details?.error === "InvalidCredentials"
        ) {
          this.revokeToken(message.to);
        }
      }
    }
    return accepted;
  }
}

async function readRequestErrors(response: Response): Promise<ExpoRequestError[]> {
  const body = ExpoRequestErrorsResponseSchema(
    // A body that is not JSON is read as no error details; the HTTP status is handled by the caller.
    await response.json().catch(() => undefined),
  );
  return body instanceof type.errors ? [] : body.errors;
}
