import { expect, test } from "bun:test";
import type { DaemonTransport, WebSocketLike } from "./daemon-client-transport-types.js";
import { createWebSocketTransportFactory } from "./daemon-client-websocket-transport.js";
import {
  describeRouteFailure,
  dialRoutes,
  pickRouteFailure,
  RouteDial,
  RouteDialError,
  type DaemonRoute,
  type RouteDialClock,
  type RouteFailure,
  type RouteWin,
} from "./route-dialer.js";

function fakeClock() {
  let now = 0;
  let sequence = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const clock: RouteDialClock = {
    now: () => now,
    setTimeout(callback, ms) {
      sequence += 1;
      timers.set(sequence, { at: now + ms, callback });
      return sequence;
    },
    clearTimeout(handle) {
      if (typeof handle === "number") timers.delete(handle);
    },
  };
  return {
    clock,
    get now() {
      return now;
    },
    get pending() {
      return timers.size;
    },
    advance(ms: number) {
      const target = now + ms;
      for (;;) {
        let next: [number, { at: number; callback: () => void }] | undefined;
        for (const entry of timers) {
          if (entry[1].at > target) continue;
          if (!next || entry[1].at < next[1].at) next = entry;
        }
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].callback();
      }
      now = target;
    },
  };
}

interface FakeTransport extends DaemonTransport {
  route: DaemonRoute;
  createdAt: number;
  closes: Array<{ code?: number; reason?: string }>;
  open(): void;
  fail(event?: unknown): void;
  error(event?: unknown): void;
  readonly state: "connecting" | "open" | "closed";
  readonly listenerCount: number;
}

/** Fake transports per route. `reactNative` ignores close() while connecting, as Android does. */
function fakeNetwork(clock: { now: number }, options: { reactNative?: boolean } = {}) {
  const transports: FakeTransport[] = [];
  const createTransport = (route: DaemonRoute): DaemonTransport => {
    const handlers = {
      open: new Set<() => void>(),
      close: new Set<(event?: unknown) => void>(),
      error: new Set<(event?: unknown) => void>(),
    };
    let state: FakeTransport["state"] = "connecting";
    const add =
      <T>(set: Set<T>) =>
      (handler: T) => {
        set.add(handler);
        return () => set.delete(handler);
      };
    const transport: FakeTransport = {
      route,
      createdAt: clock.now,
      closes: [],
      get state() {
        return state;
      },
      get listenerCount() {
        return handlers.open.size + handlers.close.size + handlers.error.size;
      },
      send() {},
      close(code, reason) {
        transport.closes.push({ code, reason });
        if (state === "connecting" && options.reactNative) return;
        if (state === "closed") return;
        state = "closed";
        for (const handler of Array.from(handlers.close)) handler({ code: code ?? 1005, reason });
      },
      open() {
        if (state !== "connecting") return;
        state = "open";
        for (const handler of Array.from(handlers.open)) handler();
      },
      fail(event) {
        if (state === "closed") return;
        state = "closed";
        for (const handler of Array.from(handlers.close)) handler(event);
      },
      error(event) {
        for (const handler of Array.from(handlers.error)) handler(event);
      },
      onOpen: add(handlers.open),
      onClose: add(handlers.close),
      onError: add(handlers.error),
      onMessage: () => () => {},
    };
    transports.push(transport);
    return transport;
  };
  return {
    transports,
    createTransport,
    of: (id: string) => transports.filter((transport) => transport.route.id === id),
  };
}

const routes: DaemonRoute[] = [
  { id: "tailscale", url: "ws://100.64.0.1:3737/ws" },
  { id: "cloudflare", url: "wss://hoorse.example.com/ws/e2ee", headers: { "CF-Access": "x" } },
];

function dial(
  time: ReturnType<typeof fakeClock>,
  network: ReturnType<typeof fakeNetwork>,
  list: DaemonRoute[] = routes,
  openTimeoutMs = 4_000,
) {
  const wins: RouteWin[] = [];
  const failed: RouteFailure[][] = [];
  const routeFailures: RouteFailure[] = [];
  const race = new RouteDial(
    list,
    {
      createTransport: network.createTransport,
      openTimeoutMs,
      staggerMs: 1_000,
      clock: time.clock,
    },
    {
      open: (win) => wins.push(win),
      failed: (failures) => failed.push(failures),
      routeFailed: (failure) => routeFailures.push(failure),
    },
  );
  race.start();
  return { race, wins, failed, routeFailures };
}

test("a primary that opens before the stagger wins and the backup never starts", () => {
  const time = fakeClock();
  const network = fakeNetwork(time);
  const { race, wins, failed } = dial(time, network);
  time.advance(600);
  network.of("tailscale")[0].open();
  time.advance(10_000);
  expect(wins).toHaveLength(1);
  expect(wins[0]).toMatchObject({ index: 0, openMs: 600, routeId: "tailscale" });
  expect(failed).toEqual([]);
  expect(network.of("cloudflare")).toEqual([]);
  expect(wins[0].transport).toBe(network.transports[0]);
  expect(network.transports[0].closes).toEqual([]);
  // The winner carries no dialer listener.
  expect(network.transports[0].listenerCount).toBe(0);
  expect(race.evidence()).toEqual([
    { routeId: "tailscale", index: 0, outcome: "won", startMs: 0, openMs: 600 },
    { routeId: "cloudflare", index: 1, outcome: "not_started", startMs: null, openMs: null },
  ]);
  expect(time.pending).toBe(0);
});

test("a route's own stagger starts the next route sooner, as a LAN address does", () => {
  const time = fakeClock();
  const network = fakeNetwork(time);
  const lan: DaemonRoute = { id: "lan", url: "ws://192.168.0.211:3737/ws/e2ee", staggerMs: 300 };
  const { wins } = dial(time, network, [lan, ...routes]);
  time.advance(299);
  expect(network.of("tailscale")).toEqual([]);
  time.advance(1);
  expect(network.of("tailscale")[0].createdAt).toBe(300);
  // The next route keeps the dial's stagger.
  time.advance(999);
  expect(network.of("cloudflare")).toEqual([]);
  time.advance(1);
  expect(network.of("cloudflare")[0].createdAt).toBe(1_300);
  network.of("tailscale")[0].open();
  expect(wins[0]).toMatchObject({ routeId: "tailscale", index: 1 });
});

test("a silent primary lets the backup start at the stagger and win; the primary is closed", () => {
  const time = fakeClock();
  const network = fakeNetwork(time);
  const { race, wins } = dial(time, network);
  time.advance(999);
  expect(network.of("cloudflare")).toEqual([]);
  time.advance(1);
  const backup = network.of("cloudflare")[0];
  expect(backup.createdAt).toBe(1_000);
  time.advance(200);
  backup.open();
  expect(wins).toHaveLength(1);
  expect(wins[0]).toMatchObject({ index: 1, openMs: 200, routeId: "cloudflare" });
  const primary = network.of("tailscale")[0];
  expect(primary.closes).toEqual([{ code: 1000, reason: "Another route opened" }]);
  expect(race.evidence()).toEqual([
    { routeId: "tailscale", index: 0, outcome: "superseded", startMs: 0, openMs: null },
    { routeId: "cloudflare", index: 1, outcome: "won", startMs: 1_000, openMs: 200 },
  ]);
  time.advance(60_000);
  expect(wins).toHaveLength(1);
  expect(time.pending).toBe(0);
});

test("a primary that fails fast starts the backup at once", () => {
  const time = fakeClock();
  const network = fakeNetwork(time);
  const { race, wins, routeFailures } = dial(time, network);
  time.advance(50);
  network.of("tailscale")[0].fail({ code: 1006, reason: "" });
  const backup = network.of("cloudflare")[0];
  expect(backup.createdAt).toBe(50);
  expect(routeFailures).toMatchObject([{ index: 0, kind: "close" }]);
  time.advance(100);
  backup.open();
  expect(wins[0]).toMatchObject({ index: 1, openMs: 100 });
  expect(race.evidence()).toEqual([
    {
      routeId: "tailscale",
      index: 0,
      outcome: "failed",
      startMs: 0,
      openMs: null,
      failure: "closed_1006",
    },
    { routeId: "cloudflare", index: 1, outcome: "won", startMs: 50, openMs: 100 },
  ]);
});

test("every route failing is one aggregated failure, last failure last", () => {
  const time = fakeClock();
  const network = fakeNetwork(time);
  const { race, wins, failed } = dial(time, network);
  time.advance(1_000);
  network.of("cloudflare")[0].fail({ code: 4003, reason: "e2ee_handshake_failed" });
  expect(failed).toEqual([]);
  time.advance(3_000);
  expect(wins).toEqual([]);
  expect(failed).toHaveLength(1);
  expect(failed[0].map((failure) => [failure.index, failure.kind])).toEqual([
    [1, "close"],
    [0, "timeout"],
  ]);
  expect(network.of("tailscale")[0].closes).toEqual([
    { code: 1001, reason: "Connection timed out" },
  ]);
  expect(race.evidence()).toEqual([
    {
      routeId: "tailscale",
      index: 0,
      outcome: "timeout",
      startMs: 0,
      openMs: null,
      failure: "connect_timeout",
    },
    {
      routeId: "cloudflare",
      index: 1,
      outcome: "failed",
      startMs: 1_000,
      openMs: null,
      failure: "e2ee_handshake_failed",
    },
  ]);
  // Evidence never carries an address.
  expect(JSON.stringify(race.evidence())).not.toContain("example.com");
  expect(JSON.stringify(race.evidence())).not.toContain("100.64");
  time.advance(60_000);
  expect(failed).toHaveLength(1);
  expect(time.pending).toBe(0);
});

test("each route keeps its own open deadline from its own start", () => {
  const time = fakeClock();
  const network = fakeNetwork(time);
  const { failed } = dial(time, network);
  time.advance(4_000);
  expect(failed).toEqual([]);
  time.advance(999);
  expect(failed).toEqual([]);
  time.advance(1);
  expect(failed[0].map((failure) => failure.kind)).toEqual(["timeout", "timeout"]);
});

test("a generic error starts the next route at once and waits briefly for the close that explains it", () => {
  const time = fakeClock();
  const network = fakeNetwork(time);
  const { race, failed, routeFailures } = dial(time, network);
  time.advance(10);
  const primary = network.of("tailscale")[0];
  primary.error({ type: "error" });
  expect(network.of("cloudflare")[0].createdAt).toBe(10);
  expect(routeFailures).toEqual([]);
  time.advance(20);
  primary.fail({ code: 1006 });
  expect(routeFailures).toMatchObject([
    { index: 0, kind: "close", reason: "Transport closed (code 1006)" },
  ]);
  network.of("cloudflare")[0].error(new Error("connect ECONNREFUSED 203.0.113.9:443"));
  expect(failed).toHaveLength(1);
  // The refusal is classified; the address in its text goes nowhere.
  expect(race.evidence().map((entry) => entry.failure)).toEqual([
    "closed_1006",
    "connection_refused",
  ]);
  expect(failed[0].map((failure) => failure.reason)).toEqual([
    "Transport closed (code 1006)",
    "ECONNREFUSED",
  ]);
  expect(JSON.stringify(failed)).not.toContain("203.0.113.9");
});

test("a generic error with no close fails its route after the grace period", () => {
  const time = fakeClock();
  const network = fakeNetwork(time);
  const { failed, routeFailures } = dial(time, network, [routes[0]]);
  network.transports[0].error();
  time.advance(249);
  expect(routeFailures).toEqual([]);
  time.advance(1);
  expect(failed[0]).toMatchObject([{ kind: "error", reason: "Transport error" }]);
  expect(network.transports[0].closes).toEqual([{ code: 1001, reason: "Reconnecting" }]);
});

test("a factory that throws fails its route and starts the next one at once", () => {
  const time = fakeClock();
  const network = fakeNetwork(time);
  const wins: RouteWin[] = [];
  const failures: RouteFailure[] = [];
  const race = new RouteDial(
    routes,
    {
      createTransport: (route) => {
        if (route.id === "tailscale") throw new Error("WebSocket is not available");
        return network.createTransport(route);
      },
      openTimeoutMs: 4_000,
      clock: time.clock,
    },
    { open: (win) => wins.push(win), failed: () => {}, routeFailed: (f) => failures.push(f) },
  );
  race.start();
  expect(failures).toMatchObject([{ index: 0, kind: "connect_failed" }]);
  network.of("cloudflare")[0].open();
  expect(wins[0]).toMatchObject({ index: 1 });
  expect(race.evidence()[0]).toMatchObject({ outcome: "failed", failure: "connect_failed" });
});

test("three routes stagger in a chain and a failure skips the rest of the wait", () => {
  const time = fakeClock();
  const network = fakeNetwork(time);
  const three = [...routes, { id: "lan", url: "ws://192.0.2.4:3737/ws/e2ee" }];
  dial(time, network, three);
  time.advance(1_000);
  expect(network.transports.map((transport) => transport.createdAt)).toEqual([0, 1_000]);
  time.advance(300);
  network.of("cloudflare")[0].fail({ code: 1006 });
  expect(network.transports.map((transport) => transport.createdAt)).toEqual([0, 1_000, 1_300]);
});

test("a loser that opens after the winner cannot win and carries no dialer listener", () => {
  const time = fakeClock();
  const network = fakeNetwork(time, { reactNative: true });
  const { wins } = dial(time, network);
  time.advance(1_000);
  const [primary, backup] = network.transports;
  time.advance(300);
  primary.open();
  expect(wins).toHaveLength(1);
  // React Native ignored the close while connecting; its transport closes it when it opens.
  expect(backup.closes).toEqual([{ code: 1000, reason: "Another route opened" }]);
  expect(backup.listenerCount).toBe(0);
  backup.open();
  expect(wins).toHaveLength(1);
});

test("a React Native socket that ignores close while connecting is closed when it opens", () => {
  const time = fakeClock();
  const sockets: Array<
    WebSocketLike & { url: string; emit(event: string): void; closes: Array<number | undefined> }
  > = [];
  // React Native keeps readyState CONNECTING and ignores close() until the socket opens.
  const factory = createWebSocketTransportFactory((url) => {
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const socket = {
      url,
      readyState: 0,
      closes: [] as Array<number | undefined>,
      send() {},
      close(code?: number) {
        socket.closes.push(code);
        if (socket.readyState === 0) return;
        socket.readyState = 3;
        socket.emit("close");
      },
      addEventListener(event: string, listener: (event: unknown) => void) {
        listeners.set(event, (listeners.get(event) ?? new Set()).add(listener));
      },
      removeEventListener(event: string, listener: (event: unknown) => void) {
        listeners.get(event)?.delete(listener);
      },
      emit(event: string) {
        if (event === "open") socket.readyState = 1;
        for (const listener of Array.from(listeners.get(event) ?? [])) listener({ code: 1000 });
      },
    };
    sockets.push(socket);
    return socket;
  });
  const wins: RouteWin[] = [];
  const race = new RouteDial(
    routes,
    {
      createTransport: (route) => factory({ url: route.url, headers: route.headers }),
      openTimeoutMs: 4_000,
      clock: time.clock,
    },
    { open: (win) => wins.push(win), failed: () => {} },
  );
  race.start();
  time.advance(1_000);
  sockets[1].emit("open");
  expect(wins).toMatchObject([{ index: 1 }]);
  expect(sockets[0].readyState).toBe(0);
  sockets[0].emit("open");
  expect(wins).toHaveLength(1);
  expect(sockets[0].readyState).toBe(3);
  expect(sockets[1].closes).toEqual([]);
});

test("cancel closes every route still connecting and reports nothing", () => {
  const time = fakeClock();
  const network = fakeNetwork(time);
  const { race, wins, failed } = dial(time, network);
  time.advance(1_000);
  race.cancel(1001, "Reconnecting");
  expect(network.transports.map((transport) => transport.closes)).toEqual([
    [{ code: 1001, reason: "Reconnecting" }],
    [{ code: 1001, reason: "Reconnecting" }],
  ]);
  network.transports[1].open();
  time.advance(60_000);
  expect(wins).toEqual([]);
  expect(failed).toEqual([]);
  expect(race.evidence().map((entry) => entry.outcome)).toEqual(["superseded", "superseded"]);
});

test("dialRoutes resolves with the winner and evidence, passing each route its headers", async () => {
  const time = fakeClock();
  const network = fakeNetwork(time);
  const seen: Array<{ url: string; headers?: Record<string, string> }> = [];
  const pending = dialRoutes(routes, {
    openTimeoutMs: 4_000,
    clock: time.clock,
    transportFactoryForRoute: (route) => (options) => {
      seen.push(options);
      return network.createTransport(route);
    },
  });
  time.advance(1_000);
  network.of("cloudflare")[0].open();
  const result = await pending;
  expect(result.routeId).toBe("cloudflare");
  expect(Object.keys(result).toSorted()).toEqual([
    "index",
    "openMs",
    "routeId",
    "routes",
    "transport",
  ]);
  expect(result.routes.map((entry) => entry.outcome)).toEqual(["superseded", "won"]);
  expect(seen).toEqual([
    { url: routes[0].url, headers: {} },
    { url: routes[1].url, headers: { "CF-Access": "x" } },
  ]);
});

test("dialRoutes rejects once when every route fails, and an abort closes what is connecting", async () => {
  const time = fakeClock();
  const network = fakeNetwork(time);
  const factory = (route: DaemonRoute) => () => network.createTransport(route);
  const failing = dialRoutes(routes, {
    openTimeoutMs: 4_000,
    clock: time.clock,
    transportFactoryForRoute: factory,
  });
  network.transports[0].fail({ code: 1006 });
  network.transports[1].fail({ code: 1006 });
  const error = await failing.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(RouteDialError);
  if (!(error instanceof RouteDialError)) throw new Error("expected a RouteDialError");
  expect(error.routes.map((entry) => entry.failure)).toEqual(["closed_1006", "closed_1006"]);

  const controller = new AbortController();
  const aborted = dialRoutes(routes, {
    openTimeoutMs: 4_000,
    clock: time.clock,
    transportFactoryForRoute: factory,
    signal: controller.signal,
  });
  controller.abort(new Error("left the screen"));
  await expect(aborted).rejects.toThrow("left the screen");
  expect(network.transports[2].closes).toEqual([{ code: 1000, reason: "Route dial aborted" }]);
});

test("a failure the user must act on speaks for the dial over a slower timeout", async () => {
  const time = fakeClock();
  const network = fakeNetwork(time);
  let settled = false;
  const pending = dialRoutes(routes, {
    openTimeoutMs: 4_000,
    clock: time.clock,
    transportFactoryForRoute: (route) => () => network.createTransport(route),
  }).finally(() => {
    settled = true;
  });
  pending.catch(() => {});
  // The primary hangs; the backup's daemon does not hold the pinned key.
  time.advance(1_000);
  network.of("cloudflare")[0].fail({ code: 4003, reason: "e2ee_handshake_failed" });
  await Promise.resolve();
  expect(settled).toBe(false);
  time.advance(3_000);
  const error = await pending.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(RouteDialError);
  if (!(error instanceof RouteDialError)) throw new Error("expected a RouteDialError");
  expect(error.message).toBe("Every route failed");
  expect(error.code).toBe("e2ee_handshake_failed");
  expect(error.routes.map((entry) => [entry.routeId, entry.outcome, entry.failure])).toEqual([
    ["tailscale", "timeout", "connect_timeout"],
    ["cloudflare", "failed", "e2ee_handshake_failed"],
  ]);
  // Neither the error nor anything it carries names a URL, host or header.
  const serialized = JSON.stringify({
    name: error.name,
    code: error.code,
    routes: error.routes,
    message: error.message,
  });
  for (const secret of ["100.64", "example.com", "CF-Access", "ws://", "wss://"])
    expect(serialized).not.toContain(secret);
});

test("without an actionable failure, the last route's failure speaks for the dial", () => {
  expect(
    pickRouteFailure([
      { routeId: "a", index: 1, kind: "close", code: "closed_1006", reason: "x" },
      { routeId: "b", index: 0, kind: "timeout", code: "connect_timeout", reason: "y" },
    ])?.routeId,
  ).toBe("b");
  expect(
    pickRouteFailure([
      { routeId: "a", index: 0, kind: "error", code: "connection_refused", reason: "x" },
      { routeId: "b", index: 1, kind: "close", code: "e2ee_handshake_failed", reason: "y" },
      { routeId: "c", index: 2, kind: "timeout", code: "connect_timeout", reason: "z" },
    ])?.routeId,
  ).toBe("b");
});

test("route failures pass only fixed wording", () => {
  expect(
    describeRouteFailure("error", new Error('Unable to resolve host "hoorse.example.com"')),
  ).toEqual({
    code: "dns_failed",
    reason: "ENOTFOUND",
  });
  expect(
    describeRouteFailure(
      "error",
      { message: "x" },
      "Failed to connect to /100.64.0.1:3737: ECONNREFUSED",
    ),
  ).toEqual({ code: "connection_refused", reason: "ECONNREFUSED" });
  expect(
    describeRouteFailure(
      "error",
      Object.assign(new Error("Authentication failed."), {
        code: "authentication_failed",
      }),
    ),
  ).toEqual({ code: "authentication_failed", reason: "authentication_failed" });
  expect(describeRouteFailure("error", undefined, "wss://hoorse.example.com/ws failed")).toEqual({
    code: "transport_error",
    reason: "Transport error",
  });
  expect(describeRouteFailure("close", { code: 1006, reason: "hoorse.example.com" })).toEqual({
    code: "closed_1006",
    reason: "Transport closed (code 1006)",
  });
  expect(describeRouteFailure("close", { code: 4003, reason: "e2ee_handshake_failed" })).toEqual({
    code: "e2ee_handshake_failed",
    reason: "e2ee_handshake_failed",
  });
});
