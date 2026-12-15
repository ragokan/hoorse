import { describe, expect, test } from "nsh/test";
import { createWebSocketTransportFactory, WEBSOCKET_WRITE_STALL_TIMEOUT_MS } from "../client/daemon-client-websocket-transport";
import type { WebSocketLike, WebSocketFactory } from "../client/daemon-client-transport-types";
import { until } from "../ext/test-support";
import { createNativeWebSocketFactory, nativeWebSocket, type NativeSocketConnection, appRoutePlatform } from "./websocket";
import { HoorseCrypto } from "hoorse-crypto";
import { useNativeE2eeCrypto } from "./e2ee";
import { createEncryptedRoute, planHostRoutes, routeOfUrl, type RoutedHost } from "./routes";
import { DaemonClient, type DaemonClientConfig } from "../client/daemon-client";
import { OpenCodeCallError } from "../client/opencode/tunnel";

describe("native WebSocket backpressure", () => {
  const MIB = 1024 * 1024;
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  /** A connection on a slow network: each write finishes only when the test says so, `finishAll` takes all the rest at once. */
  function slowConnection() {
    const writes: { data: string | Uint8Array; finish: () => void }[] = [];
    let flowing = false;
    const connection = {
      closeCode: null,
      closeReason: null,
      read: () => new Promise<null>(() => {}),
      write: (data: string | Uint8Array) =>
        flowing ? Promise.resolve() : new Promise<void>((resolve) => writes.push({ data, finish: resolve })),
      close: async () => {},
    } as unknown as NativeSocketConnection;
    return {
      connection,
      pending: () => writes.length,
      finishOne: () => writes.shift()?.finish(),
      finishAll: () => {
        flowing = true;
        while (writes.length > 0) writes.shift()!.finish();
      },
    };
  }

  async function openSocket(slow = slowConnection()) {
    const socket = nativeWebSocket("wss://hoorse.example.com/ws", {}, async () => slow.connection);
    await until(() => socket.readyState === 1, "open");
    return { socket, slow };
  }

  /** Calls to `setTimeout` while `run` runs, the test's own waits included. */
  async function countTimers(run: () => Promise<void>): Promise<number> {
    const original = globalThis.setTimeout;
    let calls = 0;
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      calls++;
      return original(...args);
    }) as typeof setTimeout;
    try {
      await run();
    } finally {
      globalThis.setTimeout = original;
    }
    return calls;
  }

  describe("a slow network", () => {
    test("holds at most 8 MiB of sends, and the next send throws as the global WebSocket's does", async () => {
      const { socket, slow } = await openSocket();
      let accepted = 0;
      let refusal: unknown;
      for (let i = 0; i < 20; i++) {
        try {
          socket.send(new Uint8Array(MIB));
          accepted++;
        } catch (error) {
          refusal = error;
          break;
        }
      }
      expect(accepted).toBe(8);
      expect(refusal).toMatchObject({ code: "ERR_NSH_QUOTA_EXCEEDED" });
      expect(socket.bufferedAmount).toBe(8 * MIB);
      // The buffer drains as the writes finish, and takes sends again.
      slow.finishAll();
      await until(() => socket.bufferedAmount === 0, "drain");
      expect(() => socket.send(new Uint8Array(MIB))).not.toThrow();
      slow.finishAll();
    });

    test("holds at most 1,024 messages", async () => {
      const { socket, slow } = await openSocket();
      let accepted = 0;
      for (let i = 0; i < 2000; i++) {
        try {
          socket.send("m");
          accepted++;
        } catch {
          break;
        }
      }
      expect(accepted).toBe(1024);
      slow.finishAll();
    });

    test("tells a listener each time a write finished and the buffer shrank", async () => {
      const { socket, slow } = await openSocket();
      const seen: number[] = [];
      const stop = socket.onBufferedAmountChange!(() => seen.push(socket.bufferedAmount ?? -1));
      for (let i = 0; i < 3; i++) socket.send(new Uint8Array(MIB));
      for (let i = 0; i < 3; i++) {
        slow.finishOne();
        await until(() => seen.length === i + 1, "a finished write");
      }
      expect(seen).toEqual([2 * MIB, MIB, 0]);
      stop();
      socket.send(new Uint8Array(MIB));
      slow.finishAll();
      await sleep(20);
      expect(seen.length).toBe(3);
    });

    test("wakes a drain that waits on the buffer when the socket closes", async () => {
      const { socket } = await openSocket();
      let woken = 0;
      socket.onBufferedAmountChange!(() => woken++);
      socket.close(1000, "done");
      await until(() => socket.readyState === 3 || woken > 0, "close");
      expect(woken).toBeGreaterThan(0);
    });
  });

  describe("a send that waits for the buffer to drain", () => {
    test("is woken by the finished write, with no polling timer in between", async () => {
      const { socket, slow } = await openSocket();
      const transport = createWebSocketTransportFactory(() => socket)({ url: "wss://hoorse.example.com/ws" });
      let drained = false;
      const timers = await countTimers(async () => {
        const sent = Promise.resolve(transport.send(new Uint8Array(3 * MIB))).then(() => {
          drained = true;
        });
        await sleep(150);
        expect(drained).toBe(false);
        slow.finishAll();
        await sent;
      });
      expect(drained).toBe(true);
      // The test's own sleep is one and the watch for a stall another; a poll every 10 ms is a timer each time.
      expect(timers).toBeLessThanOrEqual(3);
    });

    test("rejects at once when the socket closes under it", async () => {
      const { socket } = await openSocket();
      const transport = createWebSocketTransportFactory(() => socket)({ url: "wss://hoorse.example.com/ws" });
      const sent = Promise.resolve(transport.send(new Uint8Array(3 * MIB))).then(
        () => "drained",
        (error: unknown) => String(error),
      );
      transport.close(1000, "bye");
      expect(await sent).toContain("closed while draining");
    });
  });

  /** A socket with a drain event, on a fake clock, as the stall tests drive the polling one. */
  function eventSocket(watchMs: number) {
    let now = 1_000_000;
    const original = Date.now;
    Date.now = () => now;
    const listeners = new Set<() => void>();
    const socket = {
      readyState: 1,
      bufferedAmount: 8 * MIB,
      send() {},
      close() {},
      onBufferedAmountChange(listener: () => void) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    } as unknown as WebSocketLike;
    const transport = createWebSocketTransportFactory(() => socket, { drainWatchMs: watchMs })({ url: "ws://test" });
    let result: unknown = "pending";
    const write = Promise.resolve(transport.send("queued")).then(
      () => {
        result = "drained";
      },
      (error: unknown) => {
        result = error;
      },
    );
    return {
      socket,
      write,
      result: () => result,
      advance: (ms: number) => void (now += ms),
      fire: () => [...listeners].forEach((listener) => listener()),
      listeners: () => listeners.size,
      async close() {
        socket.readyState = 3;
        this.fire();
        await write;
        Date.now = original;
      },
    };
  }

  describe("the drain on a socket with a drain event keeps the polling drain's deadlines", () => {
    test("resolves at the event that brings the buffer to 1 MiB, not at the next sample", async () => {
      const drain = eventSocket(60_000);
      try {
        await sleep(15);
        expect(drain.result()).toBe("pending");
        // It waits on the socket's event, and has no timer of its own to poll with.
        expect(drain.listeners()).toBe(1);
        drain.socket.bufferedAmount = MIB;
        drain.fire();
        await drain.write;
        expect(drain.result()).toBe("drained");
        expect(drain.listeners()).toBe(0);
      } finally {
        await drain.close();
      }
    });

    test("rejects after 20 seconds without progress", async () => {
      const drain = eventSocket(10);
      try {
        for (let tick = 0; tick < 19; tick++) {
          drain.advance(1_000);
          await sleep(15);
        }
        expect(drain.result()).toBe("pending");
        drain.advance(WEBSOCKET_WRITE_STALL_TIMEOUT_MS - 19_000);
        await sleep(30);
        expect(drain.result()).toMatchObject({ code: "transport_write_timeout" });
      } finally {
        await drain.close();
      }
    });

    test("keeps a fresh progress deadline while the buffer shrinks", async () => {
      const drain = eventSocket(10);
      try {
        for (let tick = 1; tick <= 60; tick++) {
          drain.advance(1_000);
          if (tick % 15 === 0) {
            drain.socket.bufferedAmount = (drain.socket.bufferedAmount ?? 0) - MIB;
            drain.fire();
          }
          await sleep(15);
          expect(drain.result()).toBe("pending");
        }
      } finally {
        await drain.close();
      }
    });

    for (const gapMs of [5_000, 25_000, 30 * 60_000]) {
      test(`a ${gapMs} ms gap between checks starts a fresh 20-second window`, async () => {
        const drain = eventSocket(10);
        try {
          for (let tick = 0; tick < 19; tick++) {
            drain.advance(1_000);
            await sleep(15);
          }
          drain.advance(gapMs);
          await sleep(15);
          expect(drain.result()).toBe("pending");
          for (let tick = 0; tick < 19; tick++) {
            drain.advance(1_000);
            await sleep(15);
          }
          expect(drain.result()).toBe("pending");
          drain.advance(1_000);
          await drain.write;
          expect(drain.result()).toMatchObject({ code: "transport_write_timeout" });
        } finally {
          await drain.close();
        }
      });
    }
  });

  describe("every route on a native host dials through websocket.connect", () => {
    test("a route with no headers is dialled by connect too, and the sends go one write at a time", async () => {
      const slow = slowConnection();
      const dialed: { url: string; headers: Record<string, string> }[] = [];
      const factory = createNativeWebSocketFactory(async (url, { headers }) => {
        dialed.push({ url, headers });
        return slow.connection;
      });
      const socket = factory("wss://hoorse.example.com/ws");
      await until(() => socket.readyState === 1, "open");
      expect(dialed).toEqual([{ url: "wss://hoorse.example.com/ws", headers: {} }]);
      socket.send("a");
      socket.send("b");
      expect(slow.pending()).toBe(1);
      slow.finishOne();
      await until(() => slow.pending() === 1, "the second write");
      slow.finishAll();
    });

    test("a route with headers sends them", async () => {
      const slow = slowConnection();
      const dialed: Record<string, string>[] = [];
      const factory = createNativeWebSocketFactory(async (_url, { headers }) => {
        dialed.push(headers);
        return slow.connection;
      });
      factory("wss://hoorse.example.com/ws", { headers: { "CF-Access-Client-Id": "id" } });
      await until(() => dialed.length === 1, "dial");
      expect(dialed).toEqual([{ "CF-Access-Client-Id": "id" }]);
    });
  });
});

describe("a route with headers on a phone", () => {
  const ACCESS = { "CF-Access-Client-Id": "id.access", "CF-Access-Client-Secret": "secret" };
  const KEY = "CzBVep_E6Q4zWH2ix-wRNluApcrvFDleg6jN8hc8YYY";

  /** A `WebSocketConnection` the test feeds: `push` a message, `end` the stream (null) or `fail` it. */
  function fakeConnection() {
    const inbox: (string | Uint8Array | null | Error)[] = [];
    let waiting: ((value: string | Uint8Array | null | Error) => void) | null = null;
    const writes: (string | Uint8Array)[] = [];
    const closes: [number | null | undefined, string | null | undefined][] = [];
    let pendingWrites = 0;
    let maxPendingWrites = 0;
    const deliver = (value: string | Uint8Array | null | Error) => {
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve(value);
      } else inbox.push(value);
    };
    const connection: NativeSocketConnection & { closeCode: number | null; closeReason: string | null } = {
      closeCode: null,
      closeReason: null,
      async read() {
        const next = inbox.length > 0 ? inbox.shift()! : await new Promise<string | Uint8Array | null | Error>((resolve) => (waiting = resolve));
        if (next instanceof Error) throw next;
        return next;
      },
      async write(data) {
        pendingWrites++;
        maxPendingWrites = Math.max(maxPendingWrites, pendingWrites);
        await new Promise((resolve) => setTimeout(resolve, 1));
        pendingWrites--;
        writes.push(data);
      },
      async close(code, reason) {
        closes.push([code, reason]);
        connection.closeCode = code ?? 1000;
        connection.closeReason = reason ?? "";
        deliver(null);
      },
    };
    return {
      connection,
      writes,
      closes,
      maxPending: () => maxPendingWrites,
      push: (message: string | Uint8Array) => deliver(message),
      end: (code: number, reason: string) => {
        connection.closeCode = code;
        connection.closeReason = reason;
        deliver(null);
      },
      fail: (error: Error) => deliver(error),
    };
  }

  function record(transport: ReturnType<ReturnType<typeof createWebSocketTransportFactory>>) {
    const events: unknown[] = [];
    transport.onOpen(() => void events.push("open"));
    transport.onMessage((data, isBinary) => void events.push(isBinary ? ["binary", [...new Uint8Array(data as ArrayBuffer)]] : ["text", data]));
    transport.onError(() => void events.push("error"));
    transport.onClose((event) => void events.push(["close", (event as { code: number }).code, (event as { reason: string }).reason]));
    return events;
  }

  describe("a route with headers on a phone", () => {
    test("connects with the headers, opens, reads text and binary, writes in order and closes", async () => {
      const fake = fakeConnection();
      const dialed: { url: string; headers: Record<string, string> }[] = [];
      const factory = createWebSocketTransportFactory((url, options) =>
        nativeWebSocket(url, options!.headers!, async (target, { headers }) => {
          dialed.push({ url: target, headers });
          return fake.connection;
        }),
      );
      const transport = factory({ url: "wss://hoorse.example.com/ws/e2ee", headers: ACCESS });
      const events = record(transport);
      expect(() => transport.send("too early")).toThrow();
      await until(() => events.includes("open"), "open");
      expect(dialed).toEqual([{ url: "wss://hoorse.example.com/ws/e2ee", headers: ACCESS }]);
      fake.push("hello");
      fake.push(new Uint8Array([1, 2, 3]));
      await until(() => events.length === 3, "two messages");
      // A burst of sends goes one write at a time (a connection holds eight pending operations).
      for (let i = 0; i < 20; i++) void transport.send(`m${i}`);
      void transport.send(new Uint8Array([9]));
      await until(() => fake.writes.length === 21, "every write");
      expect(fake.writes.slice(0, 3)).toEqual(["m0", "m1", "m2"]);
      expect(fake.writes[20]).toEqual(new Uint8Array([9]));
      expect(fake.maxPending()).toBe(1);
      // The client's reconnect code 1001 is refused as a browser refuses it; the transport retries with 1000.
      transport.close(1001, "reconnect");
      await until(() => events.some((event) => Array.isArray(event) && event[0] === "close"), "close");
      expect(fake.closes).toEqual([[1000, "reconnect"]]);
      expect(events).toEqual(["open", ["text", "hello"], ["binary", [1, 2, 3]], ["close", 1000, "reconnect"]]);
    });

    test("a refused handshake is an error then an unclean close; a dropped connection likewise", async () => {
      const refused = createWebSocketTransportFactory((url, options) =>
        nativeWebSocket(url, options!.headers!, async () => {
          throw Object.assign(new Error("handshake refused"), { code: "EPROTO", status: 403 });
        }),
      )({ url: "wss://hoorse.example.com/ws", headers: ACCESS });
      const refusedEvents = record(refused);
      await until(() => refusedEvents.length === 2, "refusal");
      expect(refusedEvents).toEqual(["error", ["close", 1006, ""]]);

      const fake = fakeConnection();
      const dropped = createWebSocketTransportFactory((url, options) => nativeWebSocket(url, options!.headers!, async () => fake.connection))({
        url: "wss://hoorse.example.com/ws",
        headers: ACCESS,
      });
      const droppedEvents = record(dropped);
      await until(() => droppedEvents.includes("open"), "open");
      fake.fail(Object.assign(new Error("reset"), { code: "ERR_SOCKET_CLOSED" }));
      await until(() => droppedEvents.length === 3, "drop");
      expect(droppedEvents).toEqual(["open", "error", ["close", 1006, ""]]);
    });

    test("closed while connecting: never opens, and the connection that comes is closed", async () => {
      const fake = fakeConnection();
      let resolve!: (connection: NativeSocketConnection) => void;
      const transport = createWebSocketTransportFactory((url, options) =>
        nativeWebSocket(url, options!.headers!, () => new Promise((done) => (resolve = done))),
      )({ url: "wss://hoorse.example.com/ws", headers: ACCESS });
      const events = record(transport);
      transport.close(1000, "superseded");
      resolve(fake.connection);
      await until(() => events.length === 1, "close");
      expect(events).toEqual([["close", 1000, "superseded"]]);
      expect(fake.closes).toEqual([[1000, "superseded"]]);
    });

    test("the phones and the Mac keep a route with headers in the plan; the web leaves it out", () => {
      const primary = routeOfUrl("ws://100.64.0.1:3737/ws");
      const backup = createEncryptedRoute({ endpoint: "hoorse.example.com:443", useTls: true, e2eePublicKey: KEY });
      const host: RoutedHost = { routes: [primary, backup], routeHeaders: { [backup.id]: ACCESS } };
      // The backup is encrypted, so the device's crypto must be there, or the planner leaves it out for
      // that reason (hosts/host-secrets.test.ts covers it). The headless runner links the real module.
      try {
        useNativeE2eeCrypto(HoorseCrypto);
        expect(planHostRoutes(host, appRoutePlatform("ios")).routes.map((route) => route.id)).toEqual(["primary", "backup-1"]);
        expect(planHostRoutes(host, appRoutePlatform("macos")).routes.map((route) => route.id)).toEqual(["primary", "backup-1"]);
        expect(planHostRoutes(host, appRoutePlatform("web")).routes.map((route) => route.id)).toEqual(["primary"]);
      } finally {
        useNativeE2eeCrypto(null);
      }
      expect(appRoutePlatform("web")).toEqual({});
    });
  });
});

describe("a full send buffer", () => {
  const MIB = 1024 * 1024;
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  /** A daemon behind `websocket.connect`: it answers the hello; once `stall()`ed, its network takes no more writes. */
  function daemon() {
    const inbox: string[] = [];
    let wake: ((frame: string) => void) | null = null;
    const sent: (string | Uint8Array)[] = [];
    const held: (() => void)[] = [];
    let stalled = false;
    const hooks: { onWrite?: (data: string | Uint8Array) => void } = {};
    const connection = {
      closeCode: null,
      closeReason: null,
      read: () => (inbox.length > 0 ? Promise.resolve(inbox.shift()!) : new Promise<string>((resolve) => (wake = resolve))),
      write: (data: string | Uint8Array) => {
        sent.push(data);
        hooks.onWrite?.(data);
        return stalled ? new Promise<void>((resolve) => held.push(resolve)) : Promise.resolve();
      },
      close: async () => {},
    } as unknown as NativeSocketConnection;
    return {
      connection,
      sent,
      hooks,
      texts: () => sent.filter((frame): frame is string => typeof frame === "string"),
      push(message: unknown) {
        const frame = JSON.stringify(message);
        if (wake) {
          const resume = wake;
          wake = null;
          resume(frame);
        } else inbox.push(frame);
      },
      stall: () => void (stalled = true),
      release() {
        stalled = false;
        while (held.length > 0) held.shift()!();
      },
    };
  }

  /** Sends until even one byte is refused: the buffer is as full as the socket allows. */
  function fill(socket: WebSocketLike) {
    for (const size of [MIB, 16 * 1024, 256, 1]) {
      for (;;) {
        try {
          socket.send(new Uint8Array(size));
        } catch {
          break;
        }
      }
    }
  }

  /** A client of the app's kind (`suppressSendErrors`) over the native socket, connected to a daemon that can then stall. */
  async function connectedClient() {
    const host = daemon();
    const native = createNativeWebSocketFactory(async () => host.connection);
    let socket!: WebSocketLike;
    const webSocketFactory: WebSocketFactory = (url, options) => (socket = native(url, options));
    const client = new DaemonClient({
      url: "ws://127.0.0.1:3737/ws",
      clientId: "full-buffer-client",
      clientType: "mobile",
      suppressSendErrors: true,
      reconnect: { enabled: false },
      connectTimeoutMs: 4000,
      helloTimeoutMs: 4000,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      webSocketFactory,
    } as unknown as DaemonClientConfig);
    const connecting = client.connect("launch");
    await until(() => host.texts().some((frame) => frame.includes('"type":"hello"')), "the hello");
    const payload = { status: "server_info", serverId: "srv-full", hostname: "fullhost", version: "0.8.19", permissions: ["daemon.read"] };
    host.push({ type: "session", message: { type: "status", payload } });
    await connecting;
    return { client, host, socket };
  }

  test("with the buffer full, a heartbeat is dropped quietly and a call fails with the refusal", async () => {
    const { client, host, socket } = await connectedClient();
    try {
      host.stall();
      fill(socket);
      expect(socket.bufferedAmount).toBe(8 * MIB);
      const before = host.texts().length;

      expect(() =>
        client.sendHeartbeat({ deviceType: "mobile", lastActivityAt: new Date().toISOString(), appVisible: true }),
      ).not.toThrow();
      expect(host.texts().length).toBe(before);

      // What a person does (a prompt, a stop, an answer, an archive) is a call: it rejects.
      const failure = await client.opencode.call({ method: "POST", path: "/api/session/s1/prompt_async" }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure instanceof OpenCodeCallError).toBe(true);
      expect(String((failure as Error).message)).toContain("send buffer is full");
      // A refused send is not a dead connection.
      expect(client.isConnected).toBe(true);
    } finally {
      host.release();
      await client.close().catch(() => {});
    }
  });

  test("a file upload whose frame the full buffer refuses fails with the refusal, it does not lose the frame and wait", async () => {
    const { client, host, socket } = await connectedClient();
    try {
      // The buffer fills as the upload's first frame goes out: the request was accepted, the chunks are not.
      host.hooks.onWrite = (data) => {
        if (typeof data === "string") return;
        host.hooks.onWrite = undefined;
        host.stall();
        fill(socket);
      };
      const upload = client
        .uploadFile({ fileName: "notes.txt", mimeType: "text/plain", bytes: new Uint8Array(3 * 1024), chunkSize: 1024 })
        .then(
          () => "resolved" as const,
          (error: unknown) => error,
        );
      const outcome = await Promise.race([upload, sleep(1500).then(() => "waiting" as const)]);
      expect(outcome).toMatchObject({ code: "ERR_NSH_QUOTA_EXCEEDED" });
    } finally {
      host.release();
      await client.close().catch(() => {});
    }
  });
});
