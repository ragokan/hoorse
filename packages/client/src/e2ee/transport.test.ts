import { describe, expect, spyOn, test } from "bun:test";
import { MAX_WEBSOCKET_MESSAGE_BYTES } from "@hoorse/protocol/websocket-message-limit";
import type { DaemonTransport } from "../daemon-client-transport-types.js";
import {
  createTransportListeners,
  DaemonMessageTooLargeError,
} from "../daemon-client-transport-utils.js";
import {
  acceptE2eeHandshake,
  createEncryptedTransportFactory,
  E2EE_CLOSE_CODE,
  E2EE_DAEMON_HANDSHAKE_CLOSE_CODE,
  E2EE_HANDSHAKE_FAILED,
  E2EE_RANDOMNESS_UNAVAILABLE,
  E2EE_RECORD_REJECTED,
  generateE2eeKeyPair,
  type E2eeChannel,
  type E2eeKeyPair,
  NoiseProtocolError,
  type E2eePrimitives,
} from "./index.js";
import { nobleE2eePrimitives } from "./noble-primitives.js";
import { describeRouteFailure } from "../route-dialer.js";

/** A native call that fails with text that must go nowhere. */
function fails(): never {
  throw new Error("native: secret detail");
}

/** A plain transport whose socket events the test drives. */
function fakeSocket() {
  const { opens, closes, errors, messages, subscribe } = createTransportListeners();
  const sent: Array<string | Uint8Array | ArrayBuffer> = [];
  const closeCalls: Array<{ code?: number; reason?: string }> = [];
  let onSend: ((data: string | Uint8Array | ArrayBuffer) => void) | null = null;
  const transport: DaemonTransport = {
    send: (data) => {
      sent.push(data);
      onSend?.(data);
    },
    close: (code, reason) => {
      closeCalls.push({ code, reason });
    },
    ...subscribe,
  };
  return {
    transport,
    sent,
    closeCalls,
    setOnSend(next: typeof onSend) {
      onSend = next;
    },
    open: () => opens.forEach((handler) => handler()),
    deliver: (data: unknown, isBinary: boolean) =>
      messages.forEach((handler) => handler(data, isBinary)),
    closed: (event: unknown) => closes.forEach((handler) => handler(event)),
    error: (event: unknown) => errors.forEach((handler) => handler(event)),
  };
}

function bufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer;
}

/** An encrypted client over a fake socket, with a daemon side that answers through the same socket. */
function setup(
  options: { daemon?: E2eeKeyPair; pinned?: Uint8Array; primitives?: E2eePrimitives } = {},
) {
  const daemon = options.daemon ?? generateE2eeKeyPair(nobleE2eePrimitives);
  const socket = fakeSocket();
  const factory = createEncryptedTransportFactory(
    () => socket.transport,
    options.pinned ?? daemon.publicKey,
    { primitives: options.primitives ?? nobleE2eePrimitives },
  );
  const client = factory({ url: "wss://backup.example/ws/e2ee" });
  const events = {
    opened: 0,
    messages: [] as Array<{ data: unknown; isBinary: boolean }>,
    closes: [] as unknown[],
    errors: [] as unknown[],
  };
  client.onOpen(() => {
    events.opened += 1;
  });
  client.onMessage((data, isBinary) => {
    events.messages.push({ data, isBinary });
  });
  client.onClose((event) => events.closes.push(event));
  client.onError((event) => events.errors.push(event));

  const server = {
    channel: null as E2eeChannel | null,
    received: [] as Array<string | ArrayBuffer>,
    records: [] as Uint8Array[],
    lastSent: null as Uint8Array | null,
    send(frame: string | Uint8Array) {
      server.lastSent = server.channel!.seal(frame);
      socket.deliver(bufferOf(server.lastSent), true);
    },
  };
  socket.setOnSend((data) => {
    if (!(data instanceof ArrayBuffer)) throw new Error("expected an encrypted frame");
    const bytes = new Uint8Array(data);
    if (!server.channel) {
      try {
        const accepted = acceptE2eeHandshake(daemon, bytes, nobleE2eePrimitives);
        server.channel = accepted.channel;
        socket.deliver(bufferOf(accepted.message2), true);
      } catch {
        // The daemon closes a failed handshake with this code and reason.
        socket.closed({ code: E2EE_DAEMON_HANDSHAKE_CLOSE_CODE, reason: E2EE_HANDSHAKE_FAILED });
      }
      return;
    }
    server.records.push(bytes.slice());
    server.received.push(server.channel.open(bytes));
  });
  return { daemon, socket, client, events, server };
}

describe("encrypted transport", () => {
  test("opens only after the daemon proves its key, then carries frames with their kind", async () => {
    const { socket, client, events, server } = setup();
    expect(() => client.send("early")).toThrow("not open");
    socket.open();
    // The socket is open, message 1 went out and message 2 came back synchronously.
    expect(socket.sent).toHaveLength(1);
    const [handshake] = socket.sent;
    if (!(handshake instanceof ArrayBuffer))
      throw new Error("expected an encrypted handshake frame");
    expect(handshake.byteLength).toBe(48);
    expect(events.opened).toBe(1);

    await client.send(JSON.stringify({ type: "hello" }));
    await client.send(new Uint8Array([1, 2, 3]));
    await client.send(new Uint8Array([4, 5]).buffer);
    expect(server.received[0]).toBe('{"type":"hello"}');
    const [, first, second] = server.received;
    if (!(first instanceof ArrayBuffer) || !(second instanceof ArrayBuffer))
      throw new Error("expected binary frames");
    expect(new Uint8Array(first)).toEqual(new Uint8Array([1, 2, 3]));
    expect(new Uint8Array(second)).toEqual(new Uint8Array([4, 5]));
    // Every frame on the wire is binary ciphertext.
    for (const frame of socket.sent) expect(frame).toBeInstanceOf(ArrayBuffer);

    server.send('{"type":"session"}');
    server.send(new Uint8Array([9]));
    expect(events.messages).toEqual([
      { data: '{"type":"session"}', isBinary: false },
      { data: new Uint8Array([9]).buffer, isBinary: true },
    ]);
    expect(events.closes).toEqual([]);
  });

  test("an answer the pinned key did not produce closes with 4003 and reports it once", () => {
    const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
    const socket = fakeSocket();
    const client = createEncryptedTransportFactory(() => socket.transport, daemon.publicKey, {
      primitives: nobleE2eePrimitives,
    })({
      url: "wss://backup.example/ws/e2ee",
    });
    const closes: unknown[] = [];
    let opened = false;
    client.onOpen(() => {
      opened = true;
    });
    client.onClose((event) => closes.push(event));
    socket.open();
    socket.deliver(bufferOf(new Uint8Array(48).fill(7)), true);
    expect(opened).toBe(false);
    expect(socket.closeCalls).toEqual([{ code: E2EE_CLOSE_CODE, reason: E2EE_HANDSHAKE_FAILED }]);
    expect(closes).toEqual([{ code: E2EE_CLOSE_CODE, reason: E2EE_HANDSHAKE_FAILED }]);
    // The socket's own close event arrives later and is not reported again.
    socket.closed({ code: 4003, reason: E2EE_HANDSHAKE_FAILED });
    socket.error(new Error("late"));
    expect(closes).toHaveLength(1);
  });

  test("a text frame during the handshake fails it", () => {
    const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
    const socket = fakeSocket();
    const client = createEncryptedTransportFactory(() => socket.transport, daemon.publicKey, {
      primitives: nobleE2eePrimitives,
    })({
      url: "wss://backup.example/ws/e2ee",
    });
    const closes: unknown[] = [];
    client.onClose((event) => closes.push(event));
    socket.open();
    socket.deliver('{"type":"status"}', false);
    expect(closes).toEqual([{ code: E2EE_CLOSE_CODE, reason: E2EE_HANDSHAKE_FAILED }]);
  });

  test("an ordinary close during the handshake keeps its code and reason", () => {
    const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
    const socket = fakeSocket();
    const client = createEncryptedTransportFactory(() => socket.transport, daemon.publicKey, {
      primitives: nobleE2eePrimitives,
    })({
      url: "wss://backup.example/ws/e2ee",
    });
    const closes: unknown[] = [];
    client.onClose((event) => closes.push(event));
    socket.open();
    socket.closed({ code: 1001, reason: "Server shutting down" });
    expect(closes).toEqual([{ code: 1001, reason: "Server shutting down" }]);
  });

  const recordAttacks: Array<
    [string, (context: ReturnType<typeof setup>) => void | Promise<void>]
  > = [
    [
      "a replayed record",
      ({ socket, server }) => {
        server.send("one");
        socket.deliver(bufferOf(server.lastSent!), true);
      },
    ],
    [
      "the client's own record reflected back",
      async ({ socket, client, server }) => {
        server.send("one");
        await client.send("reflect me");
        socket.deliver(bufferOf(server.records.at(-1)!), true);
      },
    ],
    [
      "a plaintext text frame",
      ({ socket, server }) => {
        server.send("one");
        socket.deliver('{"type":"session"}', false);
      },
    ],
  ];

  test.each(recordAttacks)(
    "%s closes the socket with 4003 and delivers nothing from it",
    async (_label, attack) => {
      const context = setup();
      context.socket.open();
      await attack(context);
      expect(context.events.messages).toEqual([{ data: "one", isBinary: false }]);
      expect(context.socket.closeCalls).toEqual([
        { code: E2EE_CLOSE_CODE, reason: E2EE_RECORD_REJECTED },
      ]);
      expect(context.events.closes).toEqual([
        { code: E2EE_CLOSE_CODE, reason: E2EE_RECORD_REJECTED },
      ]);
      expect(() => context.client.send("after")).toThrow("not open");
    },
  );

  test("an oversized frame is refused before its nonce is spent and the connection stays usable", async () => {
    const { socket, client, server } = setup();
    socket.open();
    expect(() => client.send(new Uint8Array(MAX_WEBSOCKET_MESSAGE_BYTES))).toThrow(
      DaemonMessageTooLargeError,
    );
    await client.send("still here");
    expect(server.received).toEqual(["still here"]);
    expect(socket.closeCalls).toEqual([]);
  });

  test("closing before the socket opens never sends message 1, even if the socket opens late", () => {
    const { socket, client, events } = setup();
    client.close(1000, "cancelled");
    expect(socket.closeCalls).toEqual([{ code: 1000, reason: "cancelled" }]);
    // React Native on Android can still open a socket that was closed while connecting.
    socket.open();
    expect(socket.sent).toEqual([]);
    expect(events.opened).toBe(0);
    socket.closed({ code: 1000, reason: "cancelled" });
    expect(events.closes).toEqual([{ code: 1000, reason: "cancelled" }]);
  });

  test("a close after open forwards the daemon's code", () => {
    const { socket, events } = setup();
    socket.open();
    socket.closed({ code: 4401, reason: "Invalid daemon password" });
    expect(events.closes).toEqual([{ code: 4401, reason: "Invalid daemon password" }]);
  });

  test.each([
    [{ code: 4003, reason: E2EE_HANDSHAKE_FAILED }],
    [{ code: 4003, reason: E2EE_RECORD_REJECTED }],
    [{ code: 1008, reason: E2EE_HANDSHAKE_FAILED }],
    [{ code: 1011, reason: E2EE_RECORD_REJECTED }],
    [{ code: 4003, reason: "Incompatible protocol version" }],
    [{ code: 1000, reason: "e2ee_anything" }],
  ])("after open, a close frame claiming %p reads as an abnormal close", (event) => {
    const { socket, events } = setup();
    socket.open();
    socket.closed(event);
    expect(events.closes).toEqual([{ code: 1006, reason: "" }]);
  });

  test("during the handshake, only the daemon's refusal reads as a handshake failure", () => {
    for (const [event, reported] of [
      [
        { code: 1008, reason: E2EE_HANDSHAKE_FAILED },
        { code: E2EE_CLOSE_CODE, reason: E2EE_HANDSHAKE_FAILED },
      ],
      [
        { code: 4003, reason: "Transport send failed" },
        { code: 1006, reason: "" },
      ],
      [
        { code: 1011, reason: E2EE_RECORD_REJECTED },
        { code: 1006, reason: "" },
      ],
    ] as const) {
      const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
      const socket = fakeSocket();
      const client = createEncryptedTransportFactory(() => socket.transport, daemon.publicKey, {
        primitives: nobleE2eePrimitives,
      })({
        url: "wss://backup.example/ws/e2ee",
      });
      const closes: unknown[] = [];
      client.onClose((closed) => closes.push(closed));
      socket.open();
      socket.closed(event);
      expect(closes).toEqual([reported]);
    }
  });

  test("a device without randomness reports its own reason, not a handshake failure", () => {
    const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
    const socket = fakeSocket();
    const client = createEncryptedTransportFactory(() => socket.transport, daemon.publicKey, {
      primitives: nobleE2eePrimitives,
    })({
      url: "wss://backup.example/ws/e2ee",
    });
    const closes: unknown[] = [];
    client.onClose((event) => closes.push(event));
    const random = spyOn(crypto, "getRandomValues").mockImplementation(() => {
      throw new Error("no entropy");
    });
    try {
      socket.open();
    } finally {
      random.mockRestore();
    }
    expect(socket.sent).toEqual([]);
    expect(socket.closeCalls).toEqual([
      { code: E2EE_CLOSE_CODE, reason: E2EE_RANDOMNESS_UNAVAILABLE },
    ]);
    expect(closes).toEqual([{ code: E2EE_CLOSE_CODE, reason: E2EE_RANDOMNESS_UNAVAILABLE }]);
  });

  test("runs the handshake and every record through the primitives it was given", async () => {
    const calls: string[] = [];
    let refuseOpen = false;
    const primitives: E2eePrimitives = {
      x25519PublicKey(secretKey) {
        calls.push("publicKey");
        return nobleE2eePrimitives.x25519PublicKey(secretKey);
      },
      x25519SharedSecret(secretKey, publicKey) {
        calls.push("shared");
        return nobleE2eePrimitives.x25519SharedSecret(secretKey, publicKey);
      },
      chacha20Poly1305Seal(key, nonce, associatedData, plaintext) {
        calls.push("seal");
        return nobleE2eePrimitives.chacha20Poly1305Seal(key, nonce, associatedData, plaintext);
      },
      chacha20Poly1305Open(key, nonce, associatedData, sealed) {
        calls.push("open");
        if (refuseOpen) throw new Error("native: tag mismatch");
        return nobleE2eePrimitives.chacha20Poly1305Open(key, nonce, associatedData, sealed);
      },
    };
    // The daemon side runs noble, so this also shows the two implementations interoperate.
    const { socket, client, events, server } = setup({ primitives });
    socket.open();
    expect(events.opened).toBe(1);
    // Message 1: the ephemeral key, es and the empty payload's tag; message 2: ee and its tag.
    expect(calls).toEqual(["publicKey", "shared", "seal", "shared", "open"]);

    calls.length = 0;
    await client.send("hello");
    server.send("server_info");
    expect(server.received).toEqual(["hello"]);
    expect(events.messages).toEqual([{ data: "server_info", isBinary: false }]);
    expect(calls).toEqual(["seal", "open"]);

    // A record the primitives refuse closes the socket the same way a bad record does.
    refuseOpen = true;
    server.send("late");
    expect(events.messages).toHaveLength(1);
    expect(socket.closeCalls).toEqual([{ code: E2EE_CLOSE_CODE, reason: E2EE_RECORD_REJECTED }]);
    expect(events.closes).toEqual([{ code: E2EE_CLOSE_CODE, reason: E2EE_RECORD_REJECTED }]);
  });

  test.each([
    ["the public key throws", { x25519PublicKey: fails }],
    [
      "the public key is 33 bytes",
      {
        x25519PublicKey: (secretKey: Uint8Array) =>
          Uint8Array.of(...nobleE2eePrimitives.x25519PublicKey(secretKey), 0),
      },
    ],
    ["es throws", { x25519SharedSecret: fails }],
    ["the payload seal throws", { chacha20Poly1305Seal: fails }],
  ] satisfies [string, Partial<E2eePrimitives>][])(
    "message 1 fails as a handshake, not randomness, when %s",
    (_name, override) => {
      const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
      const socket = fakeSocket();
      const client = createEncryptedTransportFactory(() => socket.transport, daemon.publicKey, {
        primitives: { ...nobleE2eePrimitives, ...override },
      })({ url: "ws://192.168.0.211:3737/ws/e2ee" });
      const closes: unknown[] = [];
      client.onClose((event) => closes.push(event));
      socket.open();
      expect(socket.sent).toEqual([]);
      // The fixed reason only: the native error's text reaches neither the peer nor the report.
      expect(socket.closeCalls).toEqual([{ code: E2EE_CLOSE_CODE, reason: E2EE_HANDSHAKE_FAILED }]);
      expect(closes).toEqual([{ code: E2EE_CLOSE_CODE, reason: E2EE_HANDSHAKE_FAILED }]);
      // Route evidence files it as the neutral handshake failure the app shows as "Couldn't verify".
      expect(describeRouteFailure("close", closes[0]).code).toBe(E2EE_HANDSHAKE_FAILED);
    },
  );

  test("a record seal that throws reaches neither the peer nor the caller with its text", async () => {
    let failSeal = false;
    const { socket, client, events } = setup({
      primitives: {
        ...nobleE2eePrimitives,
        chacha20Poly1305Seal: (...args) => {
          if (failSeal) throw new Error("native: MARKER-7f3a");
          return nobleE2eePrimitives.chacha20Poly1305Seal(...args);
        },
      },
    });
    socket.open();
    expect(events.opened).toBe(1);
    failSeal = true;
    let caught: unknown;
    try {
      await client.send("hello");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(NoiseProtocolError);
    if (!(caught instanceof NoiseProtocolError)) throw new Error("expected a NoiseProtocolError");
    expect(caught.cause).toBeUndefined();
    expect(String(caught.stack)).not.toContain("MARKER");
    expect(String(caught)).not.toContain("MARKER");
    expect(socket.sent).toHaveLength(1);
    expect(socket.closeCalls).toEqual([{ code: E2EE_CLOSE_CODE, reason: E2EE_RECORD_REJECTED }]);
    expect(JSON.stringify(events.closes)).not.toContain("MARKER");
  });

  test("refuses a pinned key that is not 32 bytes", () => {
    const socket = fakeSocket();
    const inner = () => socket.transport;
    const create = () =>
      createEncryptedTransportFactory(inner, new Uint8Array(31), {
        primitives: nobleE2eePrimitives,
      });
    expect(create).toThrow("32 bytes");
  });
});
