import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer, type Socket } from "node:net";
import { afterEach, expect, jest, spyOn, test } from "bun:test";
import { WebSocketServer } from "ws";
import { FileTransferOpcode, encodeFileTransferFrame } from "@hoorse/protocol/binary-frames/index";
import {
  DaemonAuthenticationError,
  DaemonClient,
  DaemonClientClosedError,
  RouteDialError,
  type DaemonClientConfig,
  type DaemonRoute,
  type DaemonTransport,
  type Logger,
} from "./daemon-client";

const ROUTES: DaemonRoute[] = [
  { id: "tailscale", url: "ws://100.64.0.1:3737/ws" },
  {
    id: "cloudflare",
    url: "wss://hoorse.example.com/ws/e2ee",
    headers: { "CF-Access-Client-Id": "access-id-secret" },
  },
];

interface Frame {
  type: string;
  clientId?: string;
  message?: { type: string; requestId?: string; subscriptionId?: string };
}

interface Plan {
  openAfterMs?: number;
  failAfterMs?: number;
  acknowledgeHello?: boolean;
  /** Refuse hello as the daemon does, then close. */
  rejectHello?: "incorrect_password";
  /** The close event for `failAfterMs`. */
  failEvent?: unknown;
  errorAfterMs?: number;
  errorEvent?: unknown;
}

interface FakeTransport extends DaemonTransport {
  route: DaemonRoute;
  /** On the faked monotonic clock. */
  createdAt: number;
  sent: Frame[];
  closes: Array<{ code?: number; reason?: string }>;
  state: "connecting" | "open" | "closed";
  drop(event?: unknown): void;
  reply(message: unknown): void;
  binary(bytes: Uint8Array): void;
}

function serverInfo(serverId: string) {
  return JSON.stringify({
    type: "session",
    message: {
      type: "status",
      payload: {
        permissions: ["daemon.read"],
        status: "server_info",
        serverId,
        hostname: null,
        version: null,
      },
    },
  });
}

/**
 * Fake transports per route. `plan` sees each route's nth transport: open or fail after a delay
 * on the (faked) timers, or stay silent. A daemon answers hello, envelope pings and subscriptions.
 */
function routedHost(
  plan: (route: DaemonRoute, nth: number) => Plan | undefined,
  serverIds: Record<string, string> = {},
) {
  const transports: FakeTransport[] = [];
  const counts = new Map<string, number>();
  const create = (route: DaemonRoute): DaemonTransport => {
    const nth = counts.get(route.id) ?? 0;
    counts.set(route.id, nth + 1);
    const behaviour = plan(route, nth);
    const handlers = {
      open: new Set<() => void>(),
      close: new Set<(event?: unknown) => void>(),
      error: new Set<(event?: unknown) => void>(),
      message: new Set<(data: unknown, binary: boolean) => void>(),
    };
    const add =
      <T>(set: Set<T>) =>
      (handler: T) => {
        set.add(handler);
        return () => set.delete(handler);
      };
    const transport: FakeTransport = {
      route,
      createdAt: performance.now(),
      sent: [],
      closes: [],
      state: "connecting",
      send(data) {
        if (transport.state !== "open") throw new Error("WebSocket not open");
        const frame = JSON.parse(String(data)) as Frame;
        transport.sent.push(frame);
        if (frame.type === "ping") transport.reply('{"type":"pong"}');
        else if (frame.type === "hello" && behaviour?.rejectHello) {
          transport.reply({
            type: "hello.rejected",
            reason: behaviour.rejectHello,
            accepts: ["password"],
          });
          transport.drop({ code: 4001, reason: "Unauthorized" });
        } else if (frame.type === "hello" && behaviour?.acknowledgeHello !== false)
          transport.reply(serverInfo(serverIds[route.id] ?? "srv_home"));
        else if (frame.message?.type === "daemon.clients.subscribe.request")
          transport.reply(
            JSON.stringify({
              type: "session",
              message: {
                type: "daemon.clients.subscribe.response",
                payload: {
                  requestId: frame.message.requestId,
                  subscriptionId: `sub-${route.id}`,
                  clients: [],
                },
              },
            }),
          );
      },
      close(code, reason) {
        transport.closes.push({ code, reason });
        transport.state = "closed";
      },
      drop(event = { code: 1006, reason: "" }) {
        if (transport.state === "closed") return;
        transport.state = "closed";
        for (const handler of Array.from(handlers.close)) handler(event);
      },
      reply(message) {
        const data = typeof message === "string" ? message : JSON.stringify(message);
        for (const handler of Array.from(handlers.message)) handler(data, false);
      },
      binary(bytes) {
        for (const handler of Array.from(handlers.message)) handler(bytes, true);
      },
      onOpen: add(handlers.open),
      onClose: add(handlers.close),
      onError: add(handlers.error),
      onMessage: add(handlers.message),
    };
    if (behaviour?.openAfterMs !== undefined)
      setTimeout(() => {
        if (transport.state !== "connecting") return;
        transport.state = "open";
        for (const handler of Array.from(handlers.open)) handler();
      }, behaviour.openAfterMs);
    if (behaviour?.failAfterMs !== undefined)
      setTimeout(() => transport.drop(behaviour.failEvent), behaviour.failAfterMs);
    if (behaviour?.errorAfterMs !== undefined)
      setTimeout(() => {
        for (const handler of Array.from(handlers.error)) handler(behaviour.errorEvent);
      }, behaviour.errorAfterMs);
    transports.push(transport);
    return transport;
  };
  return {
    transports,
    of: (id: string) => transports.filter((transport) => transport.route.id === id),
    factoryForRoute: (route: DaemonRoute) => () => create(route),
    hellos: () =>
      transports.flatMap((transport) =>
        transport.sent
          .filter((frame) => frame.type === "hello")
          .map((frame) => ({ route: transport.route.id, clientId: frame.clientId })),
      ),
  };
}

interface LogEntry {
  level: "debug" | "info";
  message: string;
  fields: Record<string, unknown>;
}

function recordingLogger(entries: LogEntry[]): Logger {
  return {
    debug: (fields, message) =>
      entries.push({ level: "debug", message: message ?? "", fields: { ...fields } }),
    info: (fields, message) =>
      entries.push({ level: "info", message: message ?? "", fields: { ...fields } }),
    warn() {},
    error() {},
  };
}

function routedClient(
  host: ReturnType<typeof routedHost>,
  logs: LogEntry[],
  config: Partial<DaemonClientConfig> = {},
): DaemonClient {
  return new DaemonClient({
    routes: ROUTES,
    clientId: "phone",
    transportFactoryForRoute: host.factoryForRoute,
    connectTimeoutMs: 4_000,
    helloTimeoutMs: 4_000,
    reconnect: { enabled: true },
    logger: recordingLogger(logs),
    ...config,
  });
}

const transitions = (logs: LogEntry[]) =>
  logs.filter((entry) => entry.message === "DaemonClientTransition").map((entry) => entry.fields);
const attempts = (logs: LogEntry[]) =>
  logs.filter((entry) => entry.message === "DaemonClientAttempt").map((entry) => entry.fields);

/** A daemon stand-in on a real socket: it admits every hello and answers pings. */
function answerHello(socket: import("ws").WebSocket): void {
  socket.on("message", (data) => {
    const frame = JSON.parse(String(data)) as Frame;
    if (frame.type === "hello") socket.send(serverInfo("srv_home"));
    if (frame.type === "ping") socket.send('{"type":"pong"}');
  });
}

const cleanup: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
  jest.useRealTimers();
});

function fakeTime() {
  jest.useFakeTimers();
  return (ms: number) => jest.advanceTimersByTime(ms);
}

async function connectOnBackup(config: Partial<DaemonClientConfig> = {}, later?: Plan) {
  const advance = fakeTime();
  const host = routedHost((route, nth) => {
    if (route.id === "cloudflare") return { openAfterMs: 100 };
    return nth === 0 ? undefined : later;
  });
  const logs: LogEntry[] = [];
  const client = routedClient(host, logs, { returnToPrimary: true, ...config });
  cleanup.push(() => client.close());
  const connected = client.connect();
  advance(1_100);
  await connected;
  expect(client.getActiveRouteId()).toBe("cloudflare");
  return { advance, host, logs, client, admittedAt: performance.now() };
}

/** A one-url client on `host` whose credential arrives when the returned function is called. */
function slowCredentialClient(host: ReturnType<typeof routedHost>) {
  let release: (token: string) => void = () => {};
  let dialed: () => void = () => {};
  const firstDial = new Promise<void>((resolve) => (dialed = resolve));
  const client = new DaemonClient({
    url: "ws://home/ws",
    clientId: "phone",
    transportFactoryForRoute: (route) => {
      dialed();
      return host.factoryForRoute(route);
    },
    connectTimeoutMs: 4_000,
    helloTimeoutMs: 4_000,
    reconnect: { enabled: false },
    logger: recordingLogger([]),
    localCredential: () => new Promise<string>((resolve) => (release = resolve)),
  });
  cleanup.push(() => client.close());
  return { client, firstDial, release: (token: string) => release(token) };
}

// Review N2: a one-url client's credential has a deadline of its own, and its route's open
// deadline starts with the route, as each route's does on a routed client.
test("a one-url client's open deadline starts with its route, after a slow credential", async () => {
  const advance = fakeTime();
  const host = routedHost(() => ({ openAfterMs: 3_500 }));
  const { client, firstDial, release } = slowCredentialClient(host);
  const connected = client.connect();
  advance(3_000);
  release("token");
  await firstDial;
  advance(3_500);
  await connected;
  expect(client.getActiveRouteId()).toBe("default");
});

test("a one-url client still gives up on a credential that never comes", async () => {
  const advance = fakeTime();
  const host = routedHost(() => ({ openAfterMs: 0 }));
  const { client } = slowCredentialClient(host);
  const connected = client.connect();
  advance(4_000);
  await expect(connected).rejects.toThrow();
  expect(host.transports).toEqual([]);
});

test("url and routes are exclusive, and routes need unique IDs", () => {
  expect(() => new DaemonClient({ url: "ws://a/ws", routes: ROUTES, clientId: "c" })).toThrow(
    "url or routes, not both",
  );
  expect(() => new DaemonClient({ clientId: "c" })).toThrow("a url or at least one route");
  expect(() => new DaemonClient({ routes: [], clientId: "c" })).toThrow();
  expect(
    () =>
      new DaemonClient({
        routes: [ROUTES[0]!, { ...ROUTES[1]!, id: "tailscale" }],
        clientId: "c",
      }),
  ).toThrow("unique");
});

test("a primary that opens before the stagger carries the session; the backup never starts", async () => {
  const advance = fakeTime();
  const host = routedHost((route) => ({ openAfterMs: route.id === "tailscale" ? 300 : 50 }));
  const logs: LogEntry[] = [];
  const client = routedClient(host, logs);
  cleanup.push(() => client.close());
  const connected = client.connect();
  advance(300);
  await connected;
  expect(client.getActiveRouteId()).toBe("tailscale");
  expect(host.of("cloudflare")).toEqual([]);
  expect(host.hellos()).toEqual([{ route: "tailscale", clientId: "phone" }]);
  const routes = [
    { routeId: "tailscale", index: 0, outcome: "won", startMs: 0, openMs: 300 },
    { routeId: "cloudflare", index: 1, outcome: "not_started", startMs: null, openMs: null },
  ];
  expect(attempts(logs)).toMatchObject([{ outcome: "online", routeId: "tailscale", routes }]);
  expect(transitions(logs).at(-1)).toMatchObject({ to: "connected", routeId: "tailscale" });
  expect(logs.some((entry) => entry.message === "Connected through a backup route")).toBe(false);
});

test("a silent primary: the backup starts at the stagger, wins and alone says hello", async () => {
  const advance = fakeTime();
  const host = routedHost((route) =>
    route.id === "cloudflare" ? { openAfterMs: 200 } : undefined,
  );
  const logs: LogEntry[] = [];
  const client = routedClient(host, logs);
  cleanup.push(() => client.close());
  const connected = client.connect();
  advance(999);
  expect(host.of("cloudflare")).toEqual([]);
  advance(201);
  await connected;
  expect(client.getActiveRouteId()).toBe("cloudflare");
  expect(host.of("tailscale")[0]!.closes).toEqual([{ code: 1000, reason: "Another route opened" }]);
  expect(host.hellos()).toEqual([{ route: "cloudflare", clientId: "phone" }]);
  const info = logs.find((entry) => entry.message === "Connected through a backup route");
  expect(info).toMatchObject({ level: "info", fields: { routeId: "cloudflare" } });
  expect(attempts(logs)).toMatchObject([
    {
      outcome: "online",
      routeId: "cloudflare",
      routes: [
        { routeId: "tailscale", outcome: "superseded", startMs: 0, openMs: null },
        { routeId: "cloudflare", outcome: "won", startMs: 1_000, openMs: 200 },
      ],
    },
  ]);
  // Route evidence names routes by ID, never by address.
  const evidence = JSON.stringify([info, attempts(logs)]);
  expect(evidence).not.toContain("example.com");
  expect(evidence).not.toContain("100.64");
});

test("a primary that fails fast starts the backup at once", async () => {
  const advance = fakeTime();
  const host = routedHost((route) =>
    route.id === "tailscale" ? { failAfterMs: 30 } : { openAfterMs: 100 },
  );
  const logs: LogEntry[] = [];
  const client = routedClient(host, logs);
  cleanup.push(() => client.close());
  const start = performance.now();
  const connected = client.connect();
  advance(130);
  await connected;
  expect(host.of("cloudflare")[0]!.createdAt - start).toBe(30);
  expect(attempts(logs)[0]).toMatchObject({
    routes: [
      { outcome: "failed", failure: "closed_1006" },
      { outcome: "won", startMs: 30, openMs: 100 },
    ],
  });
});

test("every route failing is one failure with the normal backoff, then the primary is tried first", async () => {
  const advance = fakeTime();
  const random = spyOn(Math, "random").mockReturnValue(1);
  cleanup.push(() => random.mockRestore());
  const host = routedHost(() => ({ failAfterMs: 10 }));
  const logs: LogEntry[] = [];
  const client = routedClient(host, logs);
  cleanup.push(() => client.close());
  void client.connect().catch(() => {});
  advance(20);
  const failures = transitions(logs).filter((entry) => entry.to === "disconnected");
  expect(failures).toHaveLength(1);
  expect(failures[0]).toMatchObject({
    reasonCode: "transport_closed",
    reason: "Transport closed (code 1006)",
  });
  expect(attempts(logs)).toMatchObject([
    {
      outcome: "failed",
      routeId: null,
      routes: [
        { outcome: "failed", failure: "closed_1006", startMs: 0 },
        { outcome: "failed", failure: "closed_1006", startMs: 10 },
      ],
    },
  ]);
  const state = client.getConnectionState();
  expect(state).toMatchObject({ failureCode: "closed_1006" });
  expect(state.status === "disconnected" && Date.parse(state.nextRetryAt!) - Date.now()).toBe(250);
  expect(host.transports).toHaveLength(2);
  advance(249);
  expect(host.transports).toHaveLength(2);
  advance(1);
  expect(host.transports.map((transport) => transport.route.id)).toEqual([
    "tailscale",
    "cloudflare",
    "tailscale",
  ]);
});

test("a primary reaching another daemon fails that route and the backup carries the session", async () => {
  const advance = fakeTime();
  const host = routedHost(() => ({ openAfterMs: 100 }), { tailscale: "srv_other" });
  const logs: LogEntry[] = [];
  const client = routedClient(host, logs);
  cleanup.push(() => client.close());
  client.expectServerId("srv_home");
  const connected = client.connect();
  advance(100);
  expect(host.of("tailscale")[0]!.closes).toEqual([{ code: 1008, reason: "Unexpected server" }]);
  expect(host.of("cloudflare")).toHaveLength(1);
  expect(client.getConnectionState().status).toBe("connecting");
  advance(100);
  await connected;
  expect(client.getActiveRouteId()).toBe("cloudflare");
  expect(client.serverMismatch).toBe(false);
  expect(host.hellos().map((hello) => hello.route)).toEqual(["tailscale", "cloudflare"]);
  expect(transitions(logs).filter((entry) => entry.to === "disconnected")).toEqual([]);
  expect(attempts(logs)).toMatchObject([
    {
      outcome: "online",
      routeId: "cloudflare",
      routes: [
        { outcome: "failed", failure: "server_mismatch" },
        { outcome: "won", startMs: 100 },
      ],
    },
  ]);
});

test("another daemon on every route is a server mismatch", async () => {
  const advance = fakeTime();
  const host = routedHost(() => ({ openAfterMs: 100 }), {
    tailscale: "srv_other",
    cloudflare: "srv_other",
  });
  const logs: LogEntry[] = [];
  const client = routedClient(host, logs);
  cleanup.push(() => client.close());
  client.expectServerId("srv_home");
  void client.connect().catch(() => {});
  advance(200);
  expect(client.serverMismatch).toBe(true);
  expect(transitions(logs).at(-1)).toMatchObject({
    to: "disconnected",
    reasonCode: "server_mismatch",
  });
});

test("the default transport gets each route's URL and headers", async () => {
  const advance = fakeTime();
  const calls: Array<{ url: string; headers?: Record<string, string> }> = [];
  const client = new DaemonClient({
    routes: ROUTES,
    clientId: "phone",
    reconnect: { enabled: false },
    logger: recordingLogger([]),
    webSocketFactory: (url, options) => {
      calls.push({ url, headers: options?.headers });
      return { readyState: 0, send() {}, close() {} };
    },
  });
  cleanup.push(() => client.close());
  void client.connect().catch(() => {});
  advance(1_000);
  expect(calls).toEqual([
    { url: ROUTES[0]!.url, headers: {} },
    { url: ROUTES[1]!.url, headers: { "CF-Access-Client-Id": "access-id-secret" } },
  ]);
});

test("on a backup, the primary is checked after 30 s, 1, 2 and 5 min, then every 5 min", async () => {
  const { advance, host, client, admittedAt } = await connectOnBackup({}, { failAfterMs: 1 });
  advance(20 * 60_000);
  // Each check fails 1 ms after it starts; the next waits from that failure.
  expect(host.of("tailscale").map((transport) => transport.createdAt - admittedAt)).toEqual([
    -1_100, 30_000, 90_001, 210_002, 510_003, 810_004, 1_110_005,
  ]);
  expect(client.getActiveRouteId()).toBe("cloudflare");
  expect(host.hellos().map((hello) => hello.route)).toEqual(["cloudflare"]);
});

test("no primary check runs without returnToPrimary", async () => {
  const { advance, host } = await connectOnBackup({ returnToPrimary: false }, { openAfterMs: 1 });
  advance(20 * 60_000);
  expect(host.of("tailscale")).toHaveLength(1);
});

test("paused checks start nothing; resuming waits the current step again", async () => {
  const { advance, host, client, admittedAt } = await connectOnBackup({}, { failAfterMs: 1 });
  client.setRouteChecksPaused(true);
  advance(10 * 60_000);
  expect(host.of("tailscale")).toHaveLength(1);
  client.setRouteChecksPaused(false);
  advance(29_999);
  expect(host.of("tailscale")).toHaveLength(1);
  advance(1);
  expect(host.of("tailscale").at(-1)!.createdAt - admittedAt).toBe(10 * 60_000 + 30_000);
});

test("pausing while the opened primary waits for quiet closes it", async () => {
  const { advance, host, client } = await connectOnBackup({}, { openAfterMs: 100 });
  void client.ping({ timeoutMs: 60_000 }).catch(() => {});
  advance(30_100);
  const primary = host.of("tailscale")[1]!;
  expect(primary.state).toBe("open");
  client.setRouteChecksPaused(true);
  expect(primary.closes).toEqual([{ code: 1000, reason: "Route check ended" }]);
  expect(client.getActiveRouteId()).toBe("cloudflare");
});

test("no switch while a request is pending; once it settles the primary takes over and subscriptions restore once", async () => {
  const { advance, host, client, logs } = await connectOnBackup({}, { openAfterMs: 100 });
  const subscription = client.observeConnectedClients();
  await subscription.ready;
  const backup = host.of("cloudflare")[0]!;
  const pending = client.ping({ timeoutMs: 60_000 });
  advance(30_100);
  const primary = host.of("tailscale")[1]!;
  expect(primary.state).toBe("open");
  advance(5_000);
  expect(primary.sent).toEqual([]);
  expect(client.getActiveRouteId()).toBe("cloudflare");
  const pingFrame: Frame | undefined = backup.sent.findLast(
    (frame) => frame.message?.type === "ping",
  );
  const ping = pingFrame!.message!;
  backup.reply({
    type: "session",
    message: {
      type: "pong",
      payload: {
        requestId: ping.requestId,
        clientSentAt: Date.now(),
        serverReceivedAt: Date.now(),
        serverSentAt: Date.now(),
      },
    },
  });
  await pending;
  advance(250);
  expect(backup.closes).toEqual([{ code: 1000, reason: "Returning to the primary route" }]);
  expect(client.getActiveRouteId()).toBe("tailscale");
  expect(client.isConnected).toBe(true);
  expect(primary.sent[0]).toMatchObject({ type: "hello", clientId: "phone" });
  expect(host.hellos()).toEqual([
    { route: "cloudflare", clientId: "phone" },
    { route: "tailscale", clientId: "phone" },
  ]);
  const restored = primary.sent.filter(
    (frame) => frame.message?.type === "daemon.clients.subscribe.request",
  );
  expect(restored).toHaveLength(1);
  expect(subscription.subscriptionId).toBe("sub-tailscale");
  const switchLogs = logs.filter((entry) => entry.level === "info").map((entry) => entry.message);
  expect(switchLogs).toEqual([
    "Connected through a backup route",
    "Returning to the primary route",
    "Returned to the primary route",
  ]);
  expect(transitions(logs).slice(-2)).toMatchObject([
    { from: "connected", to: "connecting", event: "ROUTE_SWITCH", routeId: "tailscale" },
    { from: "connecting", to: "connected", routeId: "tailscale" },
  ]);
  expect(transitions(logs).filter((entry) => entry.to === "disconnected")).toEqual([]);
  // Back on the primary, checks stop.
  advance(30 * 60_000);
  expect(host.of("tailscale")).toHaveLength(2);
});

test("a client busy for 10 s closes the opened primary and backs off to the next check", async () => {
  const { advance, host, client, admittedAt } = await connectOnBackup({}, { openAfterMs: 100 });
  void client.ping({ timeoutMs: 60_000 }).catch(() => {});
  advance(30_100);
  const first = host.of("tailscale")[1]!;
  advance(9_999);
  expect(first.closes).toEqual([]);
  advance(1);
  expect(first.closes).toEqual([{ code: 1000, reason: "Route check ended" }]);
  expect(first.sent).toEqual([]);
  expect(client.getActiveRouteId()).toBe("cloudflare");
  // The ping timed out at 60 s; the next check, a minute after the last, finds the client quiet.
  advance(60_000);
  const second = host.of("tailscale")[2]!;
  expect(second.createdAt - admittedAt).toBe(40_100 + 60_000);
  advance(100);
  expect(client.getActiveRouteId()).toBe("tailscale");
});

test("an opened primary that dies while the client is busy leaves the backup in place", async () => {
  const { advance, host, client, admittedAt } = await connectOnBackup({}, { openAfterMs: 100 });
  void client.ping({ timeoutMs: 60_000 }).catch(() => {});
  advance(30_100);
  host.of("tailscale")[1]!.drop();
  expect(client.getActiveRouteId()).toBe("cloudflare");
  expect(host.of("cloudflare")[0]!.closes).toEqual([]);
  advance(60_000);
  expect(host.of("tailscale")[2]!.createdAt - admittedAt).toBe(30_100 + 60_000);
});

test("a primary that dies after the switch hands the session back to the backup in the same attempt", async () => {
  const advance = fakeTime();
  const host = routedHost((route, nth) => {
    if (route.id === "cloudflare") return { openAfterMs: 100 };
    if (nth === 0) return undefined;
    return { openAfterMs: 100, acknowledgeHello: nth !== 1 };
  });
  const logs: LogEntry[] = [];
  const client = routedClient(host, logs, { returnToPrimary: true });
  cleanup.push(() => client.close());
  const connected = client.connect();
  advance(1_100);
  await connected;
  const admittedAt = performance.now();
  advance(30_100);
  const primary = host.of("tailscale")[1]!;
  expect(primary.sent).toMatchObject([{ type: "hello" }]);
  expect(client.getConnectionState().status).toBe("connecting");
  primary.drop();
  expect(host.of("cloudflare")).toHaveLength(2);
  advance(100);
  expect(client.getActiveRouteId()).toBe("cloudflare");
  expect(transitions(logs).filter((entry) => entry.to === "disconnected")).toEqual([]);
  expect(attempts(logs).at(-1)).toMatchObject({
    outcome: "online",
    routeId: "cloudflare",
    routes: [
      { routeId: "tailscale", outcome: "failed", failure: "closed_1006" },
      { routeId: "cloudflare", outcome: "won" },
    ],
  });
  const info = logs.filter((entry) => entry.level === "info").map((entry) => entry.message);
  expect(info).not.toContain("Returned to the primary route");
  // The next check waits a minute, not the 30 s of a fresh backup admission.
  advance(59_999);
  expect(host.of("tailscale")).toHaveLength(2);
  advance(1);
  expect(host.of("tailscale")).toHaveLength(3);
  expect(host.of("tailscale")[2]!.createdAt - admittedAt).toBe(30_200 + 60_000);
});

test("a winning route that never admits fails alone and the backup carries the attempt", async () => {
  const advance = fakeTime();
  const host = routedHost((route) =>
    route.id === "tailscale" ? { openAfterMs: 100, acknowledgeHello: false } : { openAfterMs: 100 },
  );
  const logs: LogEntry[] = [];
  const client = routedClient(host, logs);
  cleanup.push(() => client.close());
  const connected = client.connect();
  advance(100);
  expect(host.of("cloudflare")).toEqual([]);
  advance(4_000);
  expect(host.of("tailscale")[0]!.closes).toEqual([{ code: 1001, reason: "Hello timed out" }]);
  expect(host.of("cloudflare")).toHaveLength(1);
  advance(100);
  await connected;
  expect(client.getActiveRouteId()).toBe("cloudflare");
  expect(transitions(logs).filter((entry) => entry.to === "disconnected")).toEqual([]);
  expect(attempts(logs)).toMatchObject([
    {
      outcome: "online",
      routeId: "cloudflare",
      routes: [
        { routeId: "tailscale", outcome: "timeout", failure: "hello_timeout" },
        { routeId: "cloudflare", outcome: "won", startMs: 4_100 },
      ],
    },
  ]);
});

test("an auth refusal on the winning route ends the attempt without trying the backup", async () => {
  const advance = fakeTime();
  const host = routedHost((route) =>
    route.id === "tailscale"
      ? { openAfterMs: 100, rejectHello: "incorrect_password" }
      : { openAfterMs: 100 },
  );
  const logs: LogEntry[] = [];
  const client = routedClient(host, logs);
  cleanup.push(() => client.close());
  const pending = client.connect().catch((error: unknown) => error);
  advance(100);
  expect(await pending).toBeInstanceOf(DaemonAuthenticationError);
  expect(client.authFailureReason).toBe("incorrect_password");
  advance(60_000);
  expect(host.of("cloudflare")).toEqual([]);
  expect(host.transports).toHaveLength(1);
});

test("a backup the daemon's key refuses speaks for the attempt over the primary's timeout", async () => {
  const advance = fakeTime();
  const host = routedHost((route) =>
    route.id === "cloudflare"
      ? { failAfterMs: 50, failEvent: { code: 4003, reason: "e2ee_handshake_failed" } }
      : undefined,
  );
  const logs: LogEntry[] = [];
  const client = routedClient(host, logs, { reconnect: { enabled: false } });
  cleanup.push(() => client.close());
  const pending = client.connect().catch((error: unknown) => error);
  advance(1_050);
  // The hanging primary still has its own deadline to run.
  expect(client.getConnectionState().status).toBe("connecting");
  advance(2_950);
  const error = (await pending) as RouteDialError;
  expect(error).toBeInstanceOf(RouteDialError);
  expect(error).toMatchObject({ code: "e2ee_handshake_failed", message: "Every route failed" });
  expect(error.routes.map((entry) => [entry.routeId, entry.outcome, entry.failure])).toEqual([
    ["tailscale", "timeout", "connect_timeout"],
    ["cloudflare", "failed", "e2ee_handshake_failed"],
  ]);
  expect(client.getConnectionState()).toMatchObject({
    status: "disconnected",
    reason: "e2ee_handshake_failed",
    failureCode: "e2ee_handshake_failed",
  });
  expect(client.lastError).toBe("e2ee_handshake_failed");
  expect(transitions(logs).at(-1)).toMatchObject({
    reason: "e2ee_handshake_failed",
    reasonCode: "transport_closed",
  });
});

test("route failures reach state, errors and logs as fixed text only", async () => {
  const advance = fakeTime();
  const host = routedHost((route) => ({
    errorAfterMs: 10,
    errorEvent:
      route.id === "tailscale"
        ? new Error("Failed to connect to /100.64.0.1:3737 (port 3737): ECONNREFUSED")
        : new Error('Unable to resolve host "hoorse.example.com": No address associated'),
  }));
  const logs: LogEntry[] = [];
  const client = routedClient(host, logs, { reconnect: { enabled: false } });
  cleanup.push(() => client.close());
  const pending = client.connect().catch((error: unknown) => error);
  advance(20);
  const error = (await pending) as RouteDialError;
  // Annotated, so ArkType's precompiler can tell no validator is read.
  const described: { message: string } = error;
  expect(error).toMatchObject({ code: "dns_failed" });
  expect(error.routes.map((entry) => entry.failure)).toEqual(["connection_refused", "dns_failed"]);
  expect(client.lastError).toBe("ENOTFOUND");
  const everything = JSON.stringify([
    logs,
    { ...error, message: described.message },
    client.getConnectionState(),
    client.lastError,
  ]);
  for (const secret of ["100.64", "example.com", "access-id-secret", "ws://", "wss://"])
    expect(everything).not.toContain(secret);
});

test("an OpenCode call in flight holds the switch until it is answered", async () => {
  const { advance, host, client } = await connectOnBackup({}, { openAfterMs: 100 });
  const backup = host.of("cloudflare")[0]!;
  const call = client.opencode.call({
    method: "POST",
    path: "/api/session/x/prompt",
    body: { text: "hi" },
  });
  const request: Frame = backup.sent.find(
    (frame) => frame.message?.type === "opencode.call.request",
  )!;
  advance(30_100);
  expect(host.of("tailscale")[1]!.state).toBe("open");
  advance(5_000);
  expect(client.getActiveRouteId()).toBe("cloudflare");
  expect(host.of("tailscale")[1]!.sent).toEqual([]);
  backup.reply({
    type: "session",
    message: {
      type: "opencode.call.response",
      payload: {
        requestId: request.message!.requestId,
        status: 204,
        headers: {},
        body: { encoding: "empty" },
        error: null,
      },
    },
  });
  await expect(call).resolves.toMatchObject({ status: 204 });
  advance(250);
  expect(client.getActiveRouteId()).toBe("tailscale");
});

const fileMetadata = {
  mime: "application/octet-stream",
  encoding: "binary" as const,
  modifiedAt: "2026-11-08T00:00:00Z",
  revision: "revision-1",
};

test("a file read in flight holds the switch until its bytes arrive", async () => {
  const { advance, host, client } = await connectOnBackup({}, { openAfterMs: 100 });
  const backup = host.of("cloudflare")[0]!;
  const read = client.readFile("/folder", "a.bin", "file-a");
  backup.binary(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileBegin,
      requestId: "file-a",
      metadata: { ...fileMetadata, size: 2 },
    }),
  );
  advance(30_100);
  advance(5_000);
  expect(client.getActiveRouteId()).toBe("cloudflare");
  backup.binary(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileChunk,
      requestId: "file-a",
      payload: new Uint8Array([1, 2]),
    }),
  );
  backup.binary(
    encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "file-a" }),
  );
  expect(Array.from((await read).bytes)).toEqual([1, 2]);
  advance(250);
  expect(client.getActiveRouteId()).toBe("tailscale");
});

test("a backup that drops while the checked primary is open moves the session to the primary at once", async () => {
  const { advance, host, client, logs } = await connectOnBackup({}, { openAfterMs: 100 });
  const ping = client.ping({ timeoutMs: 60_000 }).catch((error: unknown) => error);
  advance(30_100);
  const primary = host.of("tailscale")[1]!;
  expect(primary.state).toBe("open");
  host.of("cloudflare")[0]!.drop();
  expect(client.getActiveRouteId()).toBe("tailscale");
  expect(primary.sent[0]).toMatchObject({ type: "hello", clientId: "phone" });
  expect(await ping).toMatchObject({ code: "DAEMON_CONNECTION_LOST" });
  expect(transitions(logs).filter((entry) => entry.to === "disconnected")).toEqual([]);
  expect(transitions(logs).slice(-2)).toMatchObject([
    {
      to: "connecting",
      event: "ROUTE_SWITCH",
      reasonCode: "transport_closed",
      routeId: "tailscale",
    },
    { to: "connected", routeId: "tailscale" },
  ]);
  expect(host.of("cloudflare")).toHaveLength(1);
});

test("a primary that reaches another daemon sends a switch back to the backup and the next check waits longer", async () => {
  const advance = fakeTime();
  const host = routedHost(
    (route, nth) => {
      if (route.id === "cloudflare") return { openAfterMs: 100 };
      return nth === 0 ? undefined : { openAfterMs: 100 };
    },
    { tailscale: "srv_other" },
  );
  const logs: LogEntry[] = [];
  const client = routedClient(host, logs, { returnToPrimary: true });
  cleanup.push(() => client.close());
  client.expectServerId("srv_home");
  const connected = client.connect();
  advance(1_100);
  await connected;
  const admittedAt = performance.now();
  advance(30_200);
  expect(client.getActiveRouteId()).toBe("cloudflare");
  expect(client.serverMismatch).toBe(false);
  expect(host.of("tailscale")[1]!.closes).toEqual([{ code: 1008, reason: "Unexpected server" }]);
  const info = logs.filter((entry) => entry.level === "info").map((entry) => entry.message);
  expect(info).not.toContain("Returned to the primary route");
  advance(59_999);
  expect(host.of("tailscale")).toHaveLength(2);
  advance(1);
  expect(host.of("tailscale")[2]!.createdAt - admittedAt).toBe(30_200 + 60_000);
});

test("close during a race closes every route and dials nothing later", async () => {
  const advance = fakeTime();
  const host = routedHost(() => undefined);
  const client = routedClient(host, []);
  const pending = client.connect().catch((error: unknown) => error);
  advance(1_200);
  expect(host.transports).toHaveLength(2);
  await client.close();
  expect(await pending).toBeInstanceOf(DaemonClientClosedError);
  expect(host.transports.map((transport) => transport.closes)).toEqual([
    [{ code: 1000, reason: "Client closed" }],
    [{ code: 1000, reason: "Client closed" }],
  ]);
  advance(10 * 60_000);
  expect(host.transports).toHaveLength(2);
  expect(client.getConnectionState().status).toBe("disposed");
});

test("close during a switch closes the primary and dials nothing later", async () => {
  const advance = fakeTime();
  const host = routedHost((route, nth) => {
    if (route.id === "cloudflare") return { openAfterMs: 100 };
    if (nth === 0) return undefined;
    return { openAfterMs: 100, acknowledgeHello: false };
  });
  const client = routedClient(host, [], { returnToPrimary: true });
  const connected = client.connect();
  advance(1_100);
  await connected;
  advance(30_100);
  const primary = host.of("tailscale")[1]!;
  expect(primary.sent).toMatchObject([{ type: "hello" }]);
  await client.close();
  expect(primary.closes).toEqual([{ code: 1000, reason: "Client closed" }]);
  advance(10 * 60_000);
  expect(host.transports).toHaveLength(3);
  expect(client.getConnectionState().status).toBe("disposed");
});

test("close while a checked primary waits for quiet closes it", async () => {
  const { advance, host, client } = await connectOnBackup({}, { openAfterMs: 100 });
  void client.ping({ timeoutMs: 60_000 }).catch(() => {});
  advance(30_100);
  const primary = host.of("tailscale")[1]!;
  expect(primary.state).toBe("open");
  await client.close();
  expect(primary.closes).toEqual([{ code: 1000, reason: "Client closed" }]);
  expect(host.of("cloudflare")[0]!.closes).toEqual([{ code: 1000, reason: "Client closed" }]);
});

test("a real socket: a primary that accepts TCP and never upgrades loses to the backup", async () => {
  const silent: Socket[] = [];
  const tcp = createTcpServer((socket) => silent.push(socket));
  tcp.listen(0, "127.0.0.1");
  await once(tcp, "listening");
  cleanup.push(async () => {
    for (const socket of silent) socket.destroy();
    await new Promise((resolve) => tcp.close(resolve));
  });
  const http = createHttpServer();
  const wss = new WebSocketServer({ server: http });
  const upgradeHeaders: Array<Record<string, unknown>> = [];
  wss.on("connection", (socket, request) => {
    upgradeHeaders.push(request.headers);
    answerHello(socket);
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  cleanup.push(async () => {
    for (const socket of wss.clients) socket.terminate();
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => http.close(resolve));
  });
  const port = (server: { address(): unknown }) => (server.address() as { port: number }).port;
  const logs: LogEntry[] = [];
  const client = new DaemonClient({
    routes: [
      { id: "tailscale", url: `ws://127.0.0.1:${port(tcp)}/ws` },
      {
        id: "backup",
        url: `ws://127.0.0.1:${port(http)}/ws`,
        headers: { "CF-Access-Client-Id": "route-header" },
      },
    ],
    clientId: "phone",
    connectTimeoutMs: 4_000,
    helloTimeoutMs: 4_000,
    reconnect: { enabled: false },
    logger: recordingLogger(logs),
  });
  cleanup.push(() => client.close());
  const started = performance.now();
  await client.connect();
  const elapsed = performance.now() - started;
  expect(client.getActiveRouteId()).toBe("backup");
  expect(silent.length).toBeGreaterThan(0);
  // The plan's target; generous enough for a loaded machine.
  expect(elapsed).toBeLessThan(2_000);
  const [primary, backup] = attempts(logs)[0]!.routes as Array<Record<string, unknown>>;
  expect(primary).toMatchObject({ routeId: "tailscale", outcome: "superseded", startMs: 0 });
  expect(backup).toMatchObject({ routeId: "backup", outcome: "won" });
  expect(backup!.startMs).toBeGreaterThanOrEqual(1_000);
  // Bun's default WebSocket sends the route's headers.
  expect(upgradeHeaders[0]?.["cf-access-client-id"]).toBe("route-header");
});
