import { createServer } from "node:net";
import { once } from "node:events";
import { describe, expect, test, vi } from "bun:test";
import {
  createWebSocketTransportFactory,
  decodeMessageData,
  describeTransportClose,
  describeTransportError,
  extractTransportMessage,
} from "./daemon-client-transport.js";
import { defaultWebSocketFactory } from "./daemon-client-websocket-transport.js";
import { closing } from "../../../test-utils/closing.js";

/** A send into a socket whose 8 MiB buffer only drains when the test shrinks it, on a fake clock. */
function drainingWrite() {
  let now = 1_000_000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const socket = { readyState: 1, bufferedAmount: 8 * 1024 * 1024, send() {}, close() {} };
  const transport = createWebSocketTransportFactory(() => socket)({ url: "ws://test" });
  let result: unknown = "pending";
  const write = Promise.resolve(transport.send("queued")).then(
    () => {
      result = "drained";
      return undefined;
    },
    (error: unknown) => {
      result = error;
      return undefined;
    },
  );
  return {
    socket,
    write,
    result: () => result,
    advance(ms: number) {
      now += ms;
    },
    async close() {
      socket.readyState = 3;
      await write;
      clock.mockRestore();
    },
  };
}

describe("daemon-client transport helpers", () => {
  test("createWebSocketTransportFactory forwards sends when socket is open", async () => {
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    const send = vi.fn();
    const close = vi.fn();

    const factory = createWebSocketTransportFactory(() => ({
      readyState: 1,
      send,
      close,
      binaryType: "blob",
      addEventListener,
      removeEventListener,
    }));

    const transport = factory({ url: "ws://example.test" });
    await transport.send("hello");
    transport.close(1000, "bye");

    expect(send).toHaveBeenCalledWith("hello");
    expect(close).toHaveBeenCalledWith(1000, "bye");
  });

  test("createWebSocketTransportFactory passes WebSocket protocols to the socket factory", () => {
    const socketFactory = vi.fn(() => ({
      readyState: 1,
      send: vi.fn(),
      close: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));

    createWebSocketTransportFactory(socketFactory)({
      url: "ws://example.test",
      headers: { Authorization: "Bearer shared-secret" },
      protocols: ["hoorse.bearer.shared-secret"],
    });

    expect(socketFactory).toHaveBeenCalledWith("ws://example.test", {
      headers: { Authorization: "Bearer shared-secret" },
      protocols: ["hoorse.bearer.shared-secret"],
    });
  });

  test("createWebSocketTransportFactory rejects sends when socket is not open", () => {
    const factory = createWebSocketTransportFactory(() => ({
      readyState: 3,
      send: vi.fn(),
      close: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));

    const transport = factory({ url: "ws://example.test" });
    expect(() => transport.send("hello")).toThrow("WebSocket not open (readyState=3)");
  });

  test("a WebSocket drain that stops shrinking rejects after 20 seconds without progress", async () => {
    await using drain = closing(drainingWrite());
    for (let tick = 0; tick < 19; tick++) {
      drain.advance(1_000);
      await Bun.sleep(15);
    }
    expect(drain.result()).toBe("pending");
    drain.advance(1_000);
    await Bun.sleep(30);
    expect(drain.result()).toMatchObject({ code: "transport_write_timeout" });
  });

  test("a shrinking WebSocket drain keeps a fresh progress deadline across a long upload", async () => {
    await using drain = closing(drainingWrite());
    for (let tick = 1; tick <= 60; tick++) {
      drain.advance(1_000);
      if (tick % 15 === 0) drain.socket.bufferedAmount -= 1024 * 1024;
      await Bun.sleep(15);
      expect(drain.result()).toBe("pending");
    }
    drain.socket.bufferedAmount = 1024 * 1024;
    await drain.write;
    expect(drain.result()).toBe("drained");
  });

  test.each([5_000, 22_000, 30 * 60_000])(
    "a %i ms gap between drain ticks starts a fresh 20-second progress window",
    async (gapMs) => {
      await using drain = closing(drainingWrite());
      // Almost exhaust the original window, with normal ticks and no byte progress.
      for (let tick = 0; tick < 19; tick++) {
        drain.advance(1_000);
        await Bun.sleep(15);
      }
      drain.advance(gapMs);
      await Bun.sleep(15);
      expect(drain.result()).toBe("pending");
      for (let tick = 0; tick < 19; tick++) {
        drain.advance(1_000);
        await Bun.sleep(15);
      }
      expect(drain.result()).toBe("pending");
      drain.advance(1_000);
      await drain.write;
      expect(drain.result()).toMatchObject({ code: "transport_write_timeout" });
    },
  );

  test("createWebSocketTransportFactory delivers socket messages until unsubscribed", () => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const ws = {
      readyState: 1,
      send: vi.fn(),
      close: vi.fn(),
      addEventListener: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        listeners.set(event, handler);
      }),
      removeEventListener: vi.fn((event: string) => {
        listeners.delete(event);
      }),
    };

    const transport = createWebSocketTransportFactory(() => ws)({ url: "ws://example.test" });

    const onMessage = vi.fn();
    const unsubscribe = transport.onMessage(onMessage);

    const message = { data: "payload" };
    listeners.get("message")?.(message);
    expect(onMessage).toHaveBeenCalledWith("payload", false);

    unsubscribe();
    listeners.get("message")?.({ data: "after" });
    expect(onMessage).toHaveBeenCalledTimes(1);
  });

  function eventTargetAdapter(url: string) {
    const socket = new WebSocket(url);
    return {
      get readyState() {
        return socket.readyState;
      },
      get bufferedAmount() {
        return socket.bufferedAmount;
      },
      get binaryType() {
        return socket.binaryType;
      },
      set binaryType(value: string) {
        if (value !== "blob" && value !== "arraybuffer")
          throw new TypeError(`Unsupported binaryType: ${value}`);
        socket.binaryType = value;
      },
      send: (data: string | Uint8Array | ArrayBuffer) =>
        socket.send(
          typeof data === "string" || data instanceof ArrayBuffer ? data : new Uint8Array(data),
        ),
      close: (code?: number, reason?: string) => socket.close(code, reason),
      addEventListener: (event: string, listener: (value: unknown) => void) =>
        socket.addEventListener(event, listener),
      removeEventListener: (event: string, listener: (value: unknown) => void) =>
        socket.removeEventListener(event, listener),
    };
  }

  test.each([
    { name: "global WebSocket", create: (url: string) => defaultWebSocketFactory(url) },
    { name: "EventTarget adapter", create: (url: string) => eventTargetAdapter(url) },
  ])("createWebSocketTransportFactory closes a pending $name", async ({ create }) => {
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const transport = createWebSocketTransportFactory(create)({
      url: `ws://127.0.0.1:${address.port}`,
    });
    try {
      const closed = new Promise<void>((resolve) => transport.onClose(() => resolve()));
      expect(() => transport.close()).not.toThrow();
      await closed;
    } finally {
      transport.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  /**
   * A socket the way React Native 0.88 behaves on Android: `close()` before the connection is up
   * is ignored natively (WebSocketModule stores a connection only in onOpen), and when the
   * connection does come up the JS side marks the socket open again and dispatches `open`.
   */
  function androidLikeSocket() {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const socket = {
      readyState: 0,
      closes: [] as Array<{ code?: number; reason?: string }>,
      send: vi.fn(),
      close(code?: number, reason?: string) {
        if (socket.readyState >= 2) return;
        socket.readyState = 2;
        socket.closes.push({ code, reason });
      },
      addEventListener(type: string, handler: (...args: unknown[]) => void) {
        listeners.set(type, (listeners.get(type) ?? new Set()).add(handler));
      },
      removeEventListener(type: string, handler: (...args: unknown[]) => void) {
        listeners.get(type)?.delete(handler);
      },
      finishConnecting() {
        socket.readyState = 1;
        for (const handler of listeners.get("open") ?? []) handler({ type: "open" });
      },
    };
    return socket;
  }

  test("createWebSocketTransportFactory closes, at once with 1000, a socket whose connect finished after the app cancelled it", () => {
    const socket = androidLikeSocket();
    const transport = createWebSocketTransportFactory(() => socket)({ url: "ws://example.test" });

    // A probe timed out while the socket was still connecting.
    transport.close(1001, "Connection timed out");
    expect(socket.closes).toEqual([{ code: 1001, reason: "Connection timed out" }]);

    // The platform ignored that close. The socket comes up later, with nobody to send hello.
    socket.finishConnecting();

    expect(socket.closes).toEqual([
      { code: 1001, reason: "Connection timed out" },
      { code: 1000, reason: "Connection timed out" },
    ]);
  });

  test("createWebSocketTransportFactory leaves a socket that opened before it was closed to its one close", () => {
    const socket = androidLikeSocket();
    const transport = createWebSocketTransportFactory(() => socket)({ url: "ws://example.test" });
    const onOpen = vi.fn();
    transport.onOpen(onOpen);

    socket.finishConnecting();
    transport.close(1000, "done");
    socket.finishConnecting();

    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(socket.closes).toEqual([{ code: 1000, reason: "done" }]);
  });

  /**
   * A browser's WebSocket. `close()` accepts only 1000 and 3000-4999 and throws InvalidAccessError
   * for any other code before it looks at the socket's state (the WebSocket standard's close()).
   */
  function browserLikeSocket(readyState: number) {
    const socket = {
      readyState,
      closes: [] as Array<{ code?: number; reason?: string }>,
      send: vi.fn(),
      close(code?: number, reason?: string) {
        if (code !== undefined && code !== 1000 && !(code >= 3000 && code <= 4999)) {
          throw Object.assign(new Error("Invalid close code"), { name: "InvalidAccessError" });
        }
        socket.readyState = 2;
        socket.closes.push({ code, reason });
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    return socket;
  }

  test.each([
    { state: "connecting", readyState: 0 },
    { state: "open", readyState: 1 },
  ])(
    "createWebSocketTransportFactory closes a browser socket that is $state with 1000 when the reconnect code 1001 is not allowed",
    ({ readyState }) => {
      const socket = browserLikeSocket(readyState);
      const transport = createWebSocketTransportFactory(() => socket)({
        url: "ws://example.test",
      });

      expect(() => transport.close(1001, "Connection timed out")).not.toThrow();

      expect(socket.closes).toEqual([{ code: 1000, reason: "Connection timed out" }]);
    },
  );

  test("createWebSocketTransportFactory sends a close code the platform accepts unchanged", () => {
    const browser = browserLikeSocket(1);
    createWebSocketTransportFactory(() => browser)({ url: "ws://example.test" }).close(
      4003,
      "Invalid chunked transport",
    );
    const node = { ...androidLikeSocket(), readyState: 1 };
    createWebSocketTransportFactory(() => node)({ url: "ws://example.test" }).close(
      1001,
      "Reconnecting",
    );

    expect(browser.closes).toEqual([{ code: 4003, reason: "Invalid chunked transport" }]);
    expect(node.closes).toEqual([{ code: 1001, reason: "Reconnecting" }]);
  });

  test("describeTransportClose prefers reason, then message, then code", () => {
    expect(describeTransportClose({ reason: "peer closed" })).toBe("peer closed");
    expect(describeTransportClose({ message: "closed" })).toBe("closed");
    expect(describeTransportClose({ code: 1001 })).toBe("Transport closed (code 1001)");
    expect(describeTransportClose()).toBe("Transport closed");
  });

  test("describeTransportError returns normalized messages", () => {
    expect(describeTransportError(new Error("boom"))).toBe("boom");
    expect(describeTransportError({ message: "bad frame" })).toBe("bad frame");
    expect(describeTransportError()).toBe("Transport error");
  });

  test("extractTransportMessage preserves browser and Node WebSocket frame kind", () => {
    expect(extractTransportMessage({ data: "hello" })).toEqual({ data: "hello", isBinary: false });

    const view = new Uint8Array([1, 2, 3]);
    const binary = extractTransportMessage(view, true);
    expect(binary.isBinary).toBe(true);
    if (!(binary.data instanceof ArrayBuffer)) throw new Error("expected binary data");
    expect(Array.from(new Uint8Array(binary.data))).toEqual([1, 2, 3]);

    const text = extractTransportMessage(view, false);
    expect(text).toEqual({ data: "\u0001\u0002\u0003", isBinary: false });
  });

  test("decodeMessageData decodes strings, array buffers, and typed arrays", () => {
    const bytes = new TextEncoder().encode("hello");
    expect(decodeMessageData("hello")).toBe("hello");
    expect(decodeMessageData(bytes.buffer)).toBe("hello");
    expect(decodeMessageData(bytes)).toBe("hello");
  });

  test("decodeMessageData reuses one UTF-8 decoder", () => {
    const Original = TextDecoder;
    let created = 0;
    class CountingTextDecoder extends Original {
      constructor(...args: ConstructorParameters<typeof TextDecoder>) {
        super(...args);
        created++;
      }
    }
    const replace = (value: typeof TextDecoder) =>
      Object.defineProperty(globalThis, "TextDecoder", {
        value,
        configurable: true,
        writable: true,
      });
    replace(CountingTextDecoder);
    try {
      const bytes = new TextEncoder().encode("hello");
      for (let n = 0; n < 50; n++) {
        if (decodeMessageData(bytes.buffer) !== "hello") throw new Error("bad decode");
        if (decodeMessageData(bytes) !== "hello") throw new Error("bad decode");
      }
    } finally {
      replace(Original);
    }
    expect(created).toBe(0);
  });
});
