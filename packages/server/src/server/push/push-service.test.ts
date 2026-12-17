import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLogger } from "../logger.js";
import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { createPushNotifications } from "./index.js";
import { PushService } from "./push-service.js";
import { createRootLogger } from "../logger.js";
import { DaemonProblemStore } from "../problem-log/store.js";

interface ExpoMessage {
  to: string;
  title: string;
  body: string;
  sound?: "default";
  priority?: "high";
}

interface RecordedRequest {
  authorization: string | null;
  messages: ExpoMessage[];
  status: number;
}

interface ExpoReply {
  status: number;
  body: unknown;
}

interface Ticket {
  status: "ok" | "error";
  id?: string;
  message?: string;
  details?: { error: string };
}

interface FakeExpo {
  baseUrl: string;
  requests: RecordedRequest[];
  accepted(): RecordedRequest[];
}

const OK_TICKET: Ticket = { status: "ok", id: "ticket" };
const STALE_TICKET: Ticket = {
  status: "error",
  message: "gone",
  details: { error: "DeviceNotRegistered" },
};
const THROTTLED_TICKET: Ticket = {
  status: "error",
  message: "slow down",
  details: { error: "MessageRateExceeded" },
};

const PAYLOAD = { title: "Agent finished", body: "Done" };

const stops: Array<() => void> = [];

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

function tokenFor(project: string, n: number): string {
  return `ExponentPushToken[${project}-${n}]`;
}

function tokensFor(project: string, count: number): string[] {
  return Array.from({ length: count }, (_, n) => tokenFor(project, n));
}

function tokensOf(messages: ExpoMessage[]): string[] {
  return messages.map((message) => message.to);
}

function expoLike(ticketFor: (token: string) => Ticket = () => OK_TICKET) {
  return (messages: ExpoMessage[]): ExpoReply => ({
    status: 200,
    body: { data: tokensOf(messages).map(ticketFor) },
  });
}

// The batch holding `failedToken` hits a server error; the rest behave like Expo.
function failBatchWith(failedToken: string, ticketFor: (token: string) => Ticket) {
  const accept = expoLike(ticketFor);
  return (messages: ExpoMessage[]): ExpoReply => {
    if (tokensOf(messages).includes(failedToken)) {
      return {
        status: 500,
        body: { errors: [{ code: "INTERNAL_SERVER_ERROR", message: "boom" }] },
      };
    }
    return accept(messages);
  };
}

function ticketsByToken(tickets: Record<string, Ticket>): (token: string) => Ticket {
  return (token) => tickets[token] ?? OK_TICKET;
}

function startFakeExpo(reply: (messages: ExpoMessage[]) => ExpoReply): FakeExpo {
  const requests: RecordedRequest[] = [];
  const server = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method !== "POST" || url.pathname !== "/--/api/v2/push/send") {
        return new Response("not found", { status: 404 });
      }
      const messages = (await request.json()) as ExpoMessage[];
      const result = reply(messages);
      requests.push({
        authorization: request.headers.get("authorization"),
        messages,
        status: result.status,
      });
      return Response.json(result.body, { status: result.status });
    },
  });
  stops.push(() => void server.stop(true));
  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    requests,
    accepted: () => requests.filter((request) => request.status === 200),
  };
}

function createService(options: { baseUrl: string; accessToken?: string }) {
  const revoked: string[] = [];
  const service = new PushService(
    createLogger({ level: "silent" }),
    (token) => revoked.push(token),
    options,
  );
  return { service, revoked };
}

function deliveredTokens(expo: FakeExpo): string[] {
  return expo.accepted().flatMap((request) => tokensOf(request.messages));
}

function requestSizes(expo: FakeExpo): number[] {
  return expo.requests.map((request) => request.messages.length).toSorted((a, b) => a - b);
}

describe("PushService", () => {
  test.each(["ticket", "request"] as const)(
    "%s errors never disclose push tokens in logs or persisted problems",
    async (kind) => {
      const home = mkdtempSync(path.join(tmpdir(), "hoorse-push-private-log-"));
      const problems = new DaemonProblemStore({ hoorseHome: home });
      const lines: string[] = [];
      const logger = createRootLogger(undefined, {
        destination: {
          write: (line) => {
            lines.push(line);
          },
        },
        problemLog: problems,
      });
      const token = tokenFor("private-device", 0);
      const otherToken = "ExpoPushToken[another-private-device]";
      const message = `fixture rejection for ${token} and ${otherToken}`;
      const replies: Record<typeof kind, ExpoReply> = {
        ticket: {
          status: 200,
          body: {
            data: [
              {
                status: "error",
                message,
                details: { error: "DeviceNotRegistered", echoedRecipient: token, otherToken },
              },
            ],
          },
        },
        request: {
          status: 400,
          body: { errors: [{ code: "PUSH_TOO_MANY_EXPERIENCE_IDS", message }] },
        },
      };
      const expo = startFakeExpo(() => replies[kind]);
      const revoked: string[] = [];
      const service = new PushService(logger, (value) => revoked.push(value), {
        baseUrl: expo.baseUrl,
      });
      try {
        await service.sendPush([token], PAYLOAD);
        expect(tokensOf(expo.requests[0].messages)).toEqual([token]);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain("fixture rejection");
        const view = problems.list();
        expect(view.daemon.entries).toHaveLength(1);
        problems.close();
        for (const output of [
          lines.join(""),
          JSON.stringify(view),
          readFileSync(path.join(home, "problem-log.json"), "utf8"),
        ]) {
          expect(output).not.toContain(token);
          expect(output).not.toContain(otherToken);
        }
        expect(revoked).toEqual(kind === "ticket" ? [token] : []);
      } finally {
        problems.close();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  test("keeps every request within Expo's 100 message limit", async () => {
    const expo = startFakeExpo(expoLike());
    const { service } = createService({ baseUrl: expo.baseUrl });
    const tokens = tokensFor("a", 250);

    await service.sendPush(tokens, PAYLOAD);

    expect(requestSizes(expo)).toEqual([50, 100, 100]);
    expect(deliveredTokens(expo).toSorted()).toEqual(tokens.toSorted());
  });

  test("a failed batch does not stop the other batches or revoke its tokens", async () => {
    const tokens = tokensFor("a", 150);
    const staleToken = tokens[149];
    const expo = startFakeExpo(
      failBatchWith(tokens[0], ticketsByToken({ [staleToken]: STALE_TICKET })),
    );
    const { service, revoked } = createService({ baseUrl: expo.baseUrl });

    await service.sendPush(tokens, PAYLOAD);

    const statuses = expo.requests.map((request) => request.status).toSorted((a, b) => a - b);
    expect(statuses).toEqual([200, 500]);
    expect(revoked).toEqual([staleToken]);
  });

  test("survives an unparseable error response", async () => {
    const expo = startFakeExpo(() => ({ status: 502, body: "<html>bad gateway</html>" }));
    const { service, revoked } = createService({ baseUrl: expo.baseUrl });

    await service.sendPush(tokensFor("a", 2), PAYLOAD);

    expect(expo.requests).toHaveLength(1);
    expect(revoked).toEqual([]);
  });

  test("removes only the tokens Expo reports as DeviceNotRegistered", async () => {
    const stale = tokenFor("a", 1);
    const throttled = tokenFor("a", 2);
    const tickets = ticketsByToken({ [stale]: STALE_TICKET, [throttled]: THROTTLED_TICKET });
    const expo = startFakeExpo(expoLike(tickets));
    const { service, revoked } = createService({ baseUrl: expo.baseUrl });

    await service.sendPush(tokensFor("a", 4), PAYLOAD);

    expect(revoked).toEqual([stale]);
  });

  test("authenticates each batch with the access token", async () => {
    const expo = startFakeExpo(expoLike());
    const { service } = createService({ baseUrl: expo.baseUrl, accessToken: "expo-secret" });

    await service.sendPush(tokensFor("a", 101), PAYLOAD);

    expect(expo.requests).toHaveLength(2);
    expect(expo.requests.map((request) => request.authorization)).toEqual([
      "Bearer expo-secret",
      "Bearer expo-secret",
    ]);
  });

  test("sends no authorization header without an access token", async () => {
    const expo = startFakeExpo(expoLike());
    const { service } = createService({ baseUrl: expo.baseUrl });

    await service.sendPush(tokensFor("a", 1), PAYLOAD);

    expect(expo.requests.map((request) => request.authorization)).toEqual([null]);
  });
});

describe("PushService default endpoint", () => {
  test("posts to Expo's push API when no base URL is configured", async () => {
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ data: [{ status: "ok", id: "ticket" }] }),
    );
    try {
      await new PushService(createLogger({ level: "silent" }), () => undefined).sendPush(
        tokensFor("a", 1),
        PAYLOAD,
      );
      expect(fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
        ["https://exp.host/--/api/v2/push/send", "POST"],
      ]);
    } finally {
      fetch.mockRestore();
    }
  });
});

describe("push notifications through Expo", () => {
  test("a stalled Expo request times out so a later notification can be delivered", async () => {
    const blocked = Promise.withResolvers<Response>();
    let requests = 0;
    const server = Bun.serve({
      development: true,
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        requests += 1;
        if (requests === 1) return blocked.promise;
        return Response.json({ data: [OK_TICKET] });
      },
    });
    stops.push(() => {
      blocked.resolve(new Response(null, { status: 503 }));
      void server.stop(true);
    });
    const revoked: string[] = [];
    const service = new PushService(
      createLogger({ level: "silent" }),
      (token) => revoked.push(token),
      {
        baseUrl: `http://127.0.0.1:${server.port}`,
        timeoutMs: 100,
      },
    );
    await Promise.race([
      service.sendPush(tokensFor("a", 1), PAYLOAD),
      Bun.sleep(1_000).then(() => {
        throw new Error("Expo request did not time out");
      }),
    ]);
    await service.sendPush(tokensFor("a", 1), PAYLOAD);
    expect(requests).toBe(2);
    expect(revoked).toEqual([]);
  });

  test("drops a stale token from the store and authenticates with the configured access token", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "hoorse-push-expo-"));
    const filePath = path.join(home, "push-tokens.json");
    const stale = tokenFor("a", 0);
    const live = tokenFor("a", 1);
    const expo = startFakeExpo(expoLike(ticketsByToken({ [stale]: STALE_TICKET })));
    try {
      const pushNotifications = createPushNotifications({
        logger: createLogger({ level: "silent" }),
        filePath,
        expo: { baseUrl: expo.baseUrl, accessToken: "expo-secret" },
      });
      pushNotifications.renew(stale);
      pushNotifications.renew(live);

      await pushNotifications.send(PAYLOAD);

      expect(expo.requests.map((request) => request.authorization)).toEqual(["Bearer expo-secret"]);
      const stored = JSON.parse(readFileSync(filePath, "utf8")) as {
        subscriptions: Array<{ token: string }>;
      };
      expect(stored.subscriptions.map((subscription) => subscription.token)).toEqual([live]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
