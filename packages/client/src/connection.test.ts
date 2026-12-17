import { FileTransferOpcode, encodeFileTransferFrame } from "@hoorse/protocol/binary-frames/index";
import {
  adler32,
  COMPRESSED_TEXT_OPCODE,
  compressedTextBlocks,
  InflateError,
  readCompressedTextHeader,
} from "@hoorse/protocol/binary-frames/compressed-text";
import { TextFrameWindow } from "@hoorse/protocol/binary-frames/compressed-text-codec";
import { TextFrameStreamReader } from "@hoorse/protocol/binary-frames/compressed-text-stream";
import { MAX_WEBSOCKET_MESSAGE_BYTES } from "@hoorse/protocol/websocket-message-limit";
import { constants, deflateRawSync, inflateRawSync } from "node:zlib";
import { waitFor } from "../../../test-utils/bun.js";
import type { SessionOutboundMessage } from "@hoorse/protocol/messages";
import type { ConnectedClient } from "@hoorse/protocol/connected-clients";
import { expect, jest, test, spyOn } from "bun:test";
import {
  DaemonClient,
  type DaemonClientConfig,
  type DaemonTransport,
  type Logger,
} from "./daemon-client";
import { createWebSocketTransportFactory } from "./daemon-client-websocket-transport.js";

function recordTransitions(transitions: object[]): Logger {
  return {
    debug(fields, message) {
      if (message === "DaemonClientTransition") transitions.push(fields);
    },
    info() {},
    warn() {},
    error() {},
  };
}

/** The wait before the client's next dial, in the whole milliseconds `nextRetryAt` carries. */
function retryDelay(client: DaemonClient, now: number): number {
  const state = client.getConnectionState();
  if (state.status !== "disconnected" || !state.nextRetryAt) throw new Error("No retry scheduled");
  return Date.parse(state.nextRetryAt) - now;
}

// A synchronous reader over zlib, like the app's native one, and the web stream reader.
function zlibTextFrameReader() {
  const window = new TextFrameWindow();
  const decoder = new TextDecoder();
  return {
    read(frame: Uint8Array): string {
      const { length, checksum } = readCompressedTextHeader(frame, MAX_WEBSOCKET_MESSAGE_BYTES);
      const dictionary = window.dictionary();
      const text = new Uint8Array(
        inflateRawSync(compressedTextBlocks(frame), {
          finishFlush: constants.Z_SYNC_FLUSH,
          ...(dictionary.length > 0 ? { dictionary } : {}),
        }),
      );
      if (text.length !== length || adler32(text) !== checksum)
        throw new InflateError("Compressed text does not match its header");
      window.append(text);
      return decoder.decode(text);
    },
  };
}
const textFrameReaders = {
  native: () => zlibTextFrameReader(),
  stream: () => new TextFrameStreamReader(),
};

// The daemon's TextFrameCompressor, as the wire defines it (binary-frames/compressed-text.ts).
function compressedTextEncoder(): (text: string) => Uint8Array {
  const window = new TextFrameWindow();
  return (text) => {
    const bytes = Buffer.from(text, "utf8");
    const dictionary = window.dictionary();
    const packed = deflateRawSync(bytes, {
      finishFlush: constants.Z_SYNC_FLUSH,
      ...(dictionary.length > 0 ? { dictionary } : {}),
    });
    const frame = Buffer.alloc(9 + packed.length - 4);
    frame[0] = COMPRESSED_TEXT_OPCODE;
    frame.writeUInt32BE(bytes.length, 1);
    frame.writeUInt32BE(adler32(bytes), 5);
    packed.copy(frame, 9, 0, packed.length - 4);
    window.append(bytes);
    return new Uint8Array(frame);
  };
}

function connection(
  options: {
    // Leave subscription releases unanswered so a test can close the client with one in flight.
    acknowledgeReleases?: boolean;
    logger?: Logger;
    reconnect?: boolean;
    reconnectPolicy?: DaemonClientConfig["reconnect"];
    quickForegroundRetry?: boolean;
    connectTimeoutMs?: number;
    helloTimeoutMs?: number;
    acknowledgeHello?: boolean;
    /** The client asks for compressed text frames and reads them with this reader. */
    compression?: keyof typeof textFrameReaders;
    /** The daemon sends its text as compressed frames, one window per transport. */
    compressFrames?: boolean;
    onSend?: (
      request: Record<string, unknown>,
      receive: (data: string | Uint8Array) => void,
    ) => void | Promise<void>;
  } = {},
) {
  interface SentFrame {
    type: string;
    capabilities?: Record<string, unknown>;
    compression?: string[];
    message?: {
      type: string;
      requestId?: string;
      events?: string[];
      subscriptionId?: string;
    };
  }
  const sent: SentFrame[] = [];
  const closes: { code?: number; reason?: string }[] = [];
  let receive = (_data: unknown) => {};
  let compressor = compressedTextEncoder();
  // Like the daemon, compress only for a socket whose hello asked.
  let asked = false;
  let transports = 0;
  let open = () => {};
  let closed = (_event?: unknown) => {};
  const transport: DaemonTransport = {
    send(data) {
      const frame: SentFrame = JSON.parse(String(data));
      sent.push(frame);
      if (frame.type === "hello") asked = frame.compression?.includes("deflate") === true;
      if (frame.type === "hello" && options.acknowledgeHello !== false) {
        receive(
          JSON.stringify({
            type: "session",
            message: {
              type: "status",
              payload: {
                permissions: ["daemon.read", "daemon.manage", "files.read", "files.write"],
                status: "server_info",
                serverId: "test",
                hostname: null,
                version: null,
              },
            },
          }),
        );
      }
      const write = frame.message ? options.onSend?.(frame.message, receive) : undefined;
      if (
        options.acknowledgeReleases !== false &&
        frame.message?.type === "subscription.release.request"
      ) {
        receive(
          JSON.stringify({
            type: "session",
            message: {
              type: "subscription.release.response",
              payload: {
                requestId: frame.message.requestId,
                subscriptionId: frame.message.subscriptionId,
              },
            },
          }),
        );
      }
      return write;
    },
    close(code, reason) {
      closes.push({ code, reason });
    },
    onMessage(handler) {
      receive = (data) => {
        if (options.compressFrames && asked && typeof data === "string") data = compressor(data);
        handler(data, typeof data !== "string");
      };
      return () => {};
    },
    onOpen(handler) {
      open = handler;
      return () => {};
    },
    onClose(handler) {
      closed = handler;
      return () => {};
    },
    onError() {
      return () => {};
    },
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "test",
    transportFactory: () => {
      transports += 1;
      compressor = compressedTextEncoder();
      asked = false;
      return { ...transport };
    },
    ...(options.compression
      ? { createTextFrameReader: textFrameReaders[options.compression] }
      : {}),
    reconnect: {
      enabled: options.reconnect ?? false,
      quickForegroundRetry: options.quickForegroundRetry,
      ...options.reconnectPolicy,
    },
    connectTimeoutMs: options.connectTimeoutMs,
    helloTimeoutMs: options.helloTimeoutMs,
    ...(options.logger ? { logger: options.logger } : {}),
  });
  return {
    client,
    closes,
    sent,
    transports: () => transports,
    /** Delivers a frame exactly as given, bypassing the compressing daemon. */
    raw: (data: string | Uint8Array) => {
      const compress = options.compressFrames;
      options.compressFrames = false;
      try {
        receive(data);
      } finally {
        options.compressFrames = compress;
      }
    },
    /** The next text frame as the daemon would compress it, without delivering it. */
    compress: (text: string) => compressor(text),
    captureTransportCallbacks: () => ({ open, receive, closed }),
    open: () => open(),
    // Connects the client and opens the transport, resolving once the client is ready.
    establish: async () => {
      const connecting = client.connect();
      open();
      await connecting;
    },
    disconnect: (event?: unknown) => closed(event),
    binary: (bytes: Uint8Array) => receive(bytes),
    receive: (message: unknown) => receive(JSON.stringify({ type: "session", message })),
    pong: () => receive('{"type":"pong"}'),
    /** Answers the latest ping request as if the daemon received and sent it at `at`. */
    answerPing: (at: number) => {
      const ping = sent.findLast((frame) => frame.message?.type === "ping")!.message!;
      const payload = { requestId: ping.requestId, clientSentAt: at, serverReceivedAt: at };
      receive(
        JSON.stringify({
          type: "session",
          message: { type: "pong", payload: { ...payload, serverSentAt: at } },
        }),
      );
    },
  };
}

test("transition debug logs include the transport close code and reset it on reconnect", async () => {
  const transitions: object[] = [];
  const h = connection({
    logger: recordTransitions(transitions),
  });
  try {
    await h.establish();
    const admitted = transitions.at(-1);
    h.disconnect({ code: 1006, reason: "Abnormal closure" });
    expect(transitions.at(-1)).toMatchObject({
      from: "connected",
      to: "disconnected",
      event: "TRANSPORT_CLOSE",
      closeCode: 1006,
    });
    expect(admitted).toMatchObject({ closeCode: null });
    const reconnecting = h.client.connect();
    h.open();
    await reconnecting;
    expect(transitions.at(-1)).toMatchObject({ to: "connected", closeCode: null });
  } finally {
    await h.client.close();
  }
});

test("a stalled write disconnects immediately with its failure code even if the close never arrives", async () => {
  const h = connection({
    onSend: (message) =>
      message.type === "ping"
        ? Promise.reject(
            Object.assign(new Error("WebSocket write made no progress"), {
              code: "transport_write_timeout",
            }),
          )
        : undefined,
  });
  try {
    await h.establish();
    const result = await Promise.race([
      h.client.ping({ timeoutMs: 60_000 }).catch((error: unknown) => error),
      Bun.sleep(50).then(() => "still connected"),
    ]);
    expect(result).toMatchObject({ code: "DAEMON_CONNECTION_LOST" });
    expect(h.client.getConnectionState()).toMatchObject({
      status: "disconnected",
      failureCode: "transport_write_timeout",
    });
    expect(h.closes).toContainEqual({ code: 4003, reason: "Transport write stalled" });
  } finally {
    await h.client.close();
  }
});

test("an overdue drain deadline after local suspension keeps the immediate sleep-recovery owner", async () => {
  let now = 1_000_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const drain = Promise.withResolvers<void>();
  const transitions: object[] = [];
  const h = connection({
    reconnect: true,
    onSend: (message) => (message.type === "ping" ? drain.promise : undefined),
    logger: recordTransitions(transitions),
  });
  try {
    await h.establish();
    const dueAt = now + 20_000;
    const pending = h.client.ping({ timeoutMs: 60_000 }).catch((error: unknown) => error);
    now += 60 * 60_000;
    drain.reject(
      Object.assign(new Error("WebSocket write stopped making progress"), {
        code: "transport_write_timeout",
        dueAt,
      }),
    );
    await pending;
    expect(h.client.getConnectionState().status).toBe("connecting");
    expect(transitions).toContainEqual(expect.objectContaining({ reasonCode: "suspended" }));
    expect(h.closes).toContainEqual({ code: 1001, reason: "Reconnecting after sleep" });
    expect(h.closes.some((event) => event.code === 4003)).toBe(false);
  } finally {
    drain.resolve();
    await h.client.close();
    clock.mockRestore();
  }
});

test.each([22_000, 25_000, 40_000, 30 * 60_000])(
  "a real WebSocket drain survives a %i ms local sleep without a write-timeout transition",
  async (sleepMs) => {
    let now = 1_000_000;
    const clock = spyOn(Date, "now").mockImplementation(() => now);
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const emit = (event: string, data?: unknown) =>
      listeners.get(event)?.forEach((handler) => handler(data));
    const closes: Array<{ code?: number; reason?: string }> = [];
    const transitions: object[] = [];
    let pingId: string | undefined;
    const socket = {
      readyState: 1,
      bufferedAmount: 0,
      send(data: unknown) {
        const frame: { type: string; message?: { type: string; requestId?: string } } = JSON.parse(
          String(data),
        );
        if (frame.type === "hello")
          queueMicrotask(() =>
            emit("message", {
              data: JSON.stringify({
                type: "session",
                message: {
                  type: "status",
                  payload: {
                    permissions: ["daemon.read"],
                    status: "server_info",
                    serverId: "test",
                    hostname: null,
                    version: null,
                  },
                },
              }),
            }),
          );
        if (frame.message?.type === "ping") {
          pingId = frame.message.requestId;
          socket.bufferedAmount = 4 * 1024 * 1024;
        }
      },
      close(code?: number, reason?: string) {
        closes.push({ code, reason }); // A half-open socket never delivers its close event.
      },
      addEventListener(event: string, handler: (...args: unknown[]) => void) {
        listeners.set(event, (listeners.get(event) ?? new Set()).add(handler));
      },
      removeEventListener(event: string, handler: (...args: unknown[]) => void) {
        listeners.get(event)?.delete(handler);
      },
    };
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "test",
      transportFactory: createWebSocketTransportFactory(() => {
        queueMicrotask(() => emit("open"));
        return socket;
      }),
      reconnect: { enabled: true },
      logger: recordTransitions(transitions),
    });
    try {
      await client.connect();
      let outcome: unknown = "pending";
      const ping = client.ping({ timeoutMs: 600_000 }).then(
        () => {
          outcome = "answered";
          return undefined;
        },
        (error: unknown) => {
          outcome = error;
          return undefined;
        },
      );
      now += 5_000;
      await Bun.sleep(20);
      now += sleepMs - 5_000;
      await Bun.sleep(30);
      expect(client.getConnectionState().status).toBe("connected");
      expect(outcome).toBe("pending");
      expect(closes).toEqual([]);
      expect(transitions).not.toContainEqual(
        expect.objectContaining({ reasonCode: "write_timeout" }),
      );
      socket.bufferedAmount = 0;
      await Bun.sleep(20);
      emit("message", {
        data: JSON.stringify({
          type: "session",
          message: {
            type: "pong",
            payload: {
              requestId: pingId,
              clientSentAt: now,
              serverReceivedAt: now,
              serverSentAt: now,
            },
          },
        }),
      });
      await ping;
      expect(outcome).toBe("answered");
    } finally {
      socket.readyState = 3;
      await client.close();
      clock.mockRestore();
    }
  },
);

test("a flapping host retains backoff until its connection has stayed healthy", async () => {
  let now = 1_000_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const random = spyOn(Math, "random").mockReturnValue(1);
  const h = connection({ reconnect: true });
  const nextDelay = () => {
    const state = h.client.getConnectionState();
    return state.status === "disconnected" && state.nextRetryAt
      ? Date.parse(state.nextRetryAt) - now
      : null;
  };
  try {
    await h.establish();
    h.disconnect();
    expect(nextDelay()).toBe(250);
    now += 250;
    await h.establish();
    h.disconnect();
    expect(nextDelay()).toBe(500);
    now += 500;
    await h.establish();
    h.disconnect();
    expect(nextDelay()).toBe(1000);
    now += 1000;
    await h.establish();
    for (let tick = 0; tick < 3; tick++) {
      now += 10_000;
      h.pong();
    }
    h.disconnect();
    expect(nextDelay()).toBe(250);
  } finally {
    await h.client.close();
    clock.mockRestore();
    random.mockRestore();
  }
});

test.each([
  [1, [250, 500, 1000, 1500, 1500, 1500]],
  [0, [187, 375, 750, 1125, 1125, 1125]],
])("after a drop the client redials on the ladder, at jitter %d", async (jitter, expected) => {
  let now = 1_000_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const random = spyOn(Math, "random").mockReturnValue(jitter);
  const h = connection({ reconnect: true });
  try {
    await h.establish();
    h.disconnect({ code: 1006 });
    const delays = [retryDelay(h.client, now)];
    while (delays.length < expected.length) {
      now += delays.at(-1)!;
      h.client.ensureConnected({ reason: "retry" });
      h.disconnect({ code: 1006 });
      delays.push(retryDelay(h.client, now));
    }
    expect(delays).toEqual(expected);
  } finally {
    await h.client.close();
    clock.mockRestore();
    random.mockRestore();
  }
});

test.each([
  ["without a prolonged-offline cap", undefined, 30_000],
  ["on desktop", 60_000, 60_000],
  ["on a phone", 300_000, 300_000],
] as const)(
  "two minutes into an outage the ladder hands over to the capped backoff %s",
  async (_platform, prolongedMaxMs, capMs) => {
    let now = 1_000_000;
    let elapsed = 0;
    const wall = spyOn(Date, "now").mockImplementation(() => now);
    const monotonic = spyOn(performance, "now").mockImplementation(() => elapsed);
    const random = spyOn(Math, "random").mockReturnValue(1);
    const h = connection({
      reconnect: true,
      reconnectPolicy: prolongedMaxMs
        ? { prolongedOffline: { afterMs: 120_000, maxDelayMs: prolongedMaxMs } }
        : {},
    });
    try {
      await h.establish();
      h.disconnect({ code: 1006 });
      const ladder: number[] = [];
      let delay = retryDelay(h.client, now);
      while (elapsed < 120_000) {
        ladder.push(delay);
        now += delay;
        elapsed += delay;
        h.client.ensureConnected({ reason: "retry" });
        h.disconnect({ code: 1006 });
        delay = retryDelay(h.client, now);
      }
      expect(ladder.slice(0, 4)).toEqual([250, 500, 1000, 1500]);
      expect(new Set(ladder.slice(3))).toEqual(new Set([1500]));
      // At the slowest jitter; the fastest makes 55 and the mean about 47.
      let dialAt = 0;
      const dialsInFirstMinute = ladder.filter((wait) => (dialAt += wait) < 60_000).length;
      expect(dialsInFirstMinute).toBe(41);
      expect(delay).toBe(capMs);
    } finally {
      await h.client.close();
      wall.mockRestore();
      monotonic.mockRestore();
      random.mockRestore();
    }
  },
);

test("resume verifies a quiet socket before replacing it when the fresh check expires", async () => {
  let now = 1_000_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  jest.useFakeTimers();
  const h = connection({ reconnect: true });
  try {
    await h.establish();
    const pending = h.client.ping({ timeoutMs: 60_000 }).catch((error: unknown) => error);
    // A short background is still inside the daemon's 45-second application lease.
    now += 20_000;
    h.client.ensureConnected({ resume: true });
    expect(h.client.getConnectionState().status).toBe("connected");
    expect(h.sent.filter((frame) => frame.type === "hello")).toHaveLength(1);
    expect(h.sent.filter((frame) => frame.message?.type === "ping")).toHaveLength(2);
    // Repeated native/desktop wake signals share the same check, without another deadline.
    h.client.ensureConnected({ resume: true });
    expect(h.sent.filter((frame) => frame.message?.type === "ping")).toHaveLength(2);
    // The check's 10 s deadline, on the fake clock.
    jest.advanceTimersByTime(10_100);
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    expect(h.client.getConnectionState().status).toBe("connecting");
    h.open();
    expect(h.sent.filter((frame) => frame.type === "hello")).toHaveLength(2);
    expect(h.client.isConnected).toBe(true);
    expect(await pending).toMatchObject({ code: "DAEMON_CONNECTION_LOST" });
    // Duplicate native/desktop wake signals cannot replace the freshly admitted socket.
    h.client.ensureConnected({ resume: true });
    expect(h.sent.filter((frame) => frame.type === "hello")).toHaveLength(2);
  } finally {
    await h.client.close();
    jest.useRealTimers();
    clock.mockRestore();
  }
}, 15_000);

test("foreground replaces the pending handshake immediately and repeated wake signals share it", async () => {
  let now = 1_000_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const transitions: object[] = [];
  const h = connection({ reconnect: true, logger: recordTransitions(transitions) });
  try {
    const pending = h.client.connect();
    void pending.catch(() => {});
    now += 2_000;
    h.client.ensureConnected({ resume: true, restartBackoff: true });
    expect(h.closes).toHaveLength(1);
    now += 800;
    h.client.ensureConnected({ reason: "notification", restartBackoff: true });
    expect(h.closes).toHaveLength(1);
    expect(
      transitions.filter((entry) => Reflect.get(entry, "event") === "CONNECT_REQUEST"),
    ).toHaveLength(2);
    h.open();
    await pending;
    expect(h.client.isConnected).toBe(true);
  } finally {
    await h.client.close();
    clock.mockRestore();
  }
});

test("a retired transport cannot send hello, admit or disconnect the replacement", async () => {
  const h = connection({ reconnect: true });
  h.client.expectServerId("test");
  const original = h.client.connect();
  void original.catch(() => {});
  const retired = h.captureTransportCallbacks();
  try {
    h.client.ensureConnected({ resume: true });
    retired.open();
    retired.receive(
      JSON.stringify({
        type: "session",
        message: {
          type: "status",
          payload: {
            status: "server_info",
            serverId: "retired",
            permissions: ["daemon.read"],
            hostname: null,
            version: null,
          },
        },
      }),
    );
    retired.closed({ code: 1006 });
    expect(h.client.getConnectionState().status).toBe("connecting");
    expect(h.sent).toHaveLength(0);
    h.open();
    await original;
    retired.closed({ code: 1006 });
    expect(h.client.isConnected).toBe(true);
    expect(h.client.serverMismatch).toBe(false);
  } finally {
    await h.client.close();
  }
});

test("foreground gets exactly one quick retry, then ordinary backoff even with another trigger", async () => {
  const random = spyOn(Math, "random").mockReturnValue(0);
  const quick = Promise.withResolvers<void>();
  const h = connection({
    reconnect: true,
    quickForegroundRetry: true,
    logger: {
      ...recordTransitions([]),
      debug(fields, event) {
        if (
          event === "DaemonClientAttemptStarted" &&
          Reflect.get(fields, "reason") === "quick_retry"
        )
          quick.resolve();
      },
    },
  });
  try {
    const original = h.client.connect().catch(() => {});
    const wake = {};
    h.client.ensureConnected({ resume: true, wake });
    h.disconnect({ code: 1006 });
    await quick.promise;
    h.disconnect({ code: 1006 });
    const backoff = h.client.getConnectionState();
    expect(backoff).toMatchObject({ status: "disconnected", nextRetryAt: expect.any(String) });
    h.client.ensureConnected({ restartBackoff: true, wake, reason: "notification" });
    expect(h.client.getConnectionState()).toEqual(backoff);
    await h.client.close();
    await original;
  } finally {
    random.mockRestore();
    await h.client.close();
  }
});

test.each(["focus", "notification"] as const)(
  "focus and host-open interrupts after %s are bounded and preserve the reconnect ladder",
  async (trigger) => {
    let now = 1_000_000;
    let monotonic = 0;
    const clock = spyOn(Date, "now").mockImplementation(() => now);
    const elapsed = spyOn(performance, "now").mockImplementation(() => monotonic);
    const random = spyOn(Math, "random").mockReturnValue(0);
    const transitions: object[] = [];
    const h = connection({
      reconnect: true,
      quickForegroundRetry: true,
      logger: recordTransitions(transitions),
    });
    const dials = () =>
      transitions.filter((entry) => Reflect.get(entry, "event") === "CONNECT_REQUEST").length;
    try {
      await h.establish();
      h.disconnect({ code: 1000 });
      const wake = {};
      h.client.ensureConnected({ reason: trigger, restartBackoff: true, wake });
      h.disconnect({ code: 1013 });
      await Bun.sleep(15);
      expect(dials()).toBe(3);
      h.disconnect({ code: 1013 });
      const backoff = h.client.getConnectionState();
      for (let burst = 0; burst < 5; burst++) {
        now += 180;
        monotonic += 180;
        h.client.ensureConnected({ reason: "host_open", restartBackoff: true, wake });
        h.client.ensureConnected({ reason: "focus", restartBackoff: true, wake });
      }
      expect(dials()).toBe(3);
      expect(h.client.getConnectionState()).toEqual(backoff);
      now += 1_100;
      monotonic += 1_100;
      h.client.ensureConnected({ reason: "focus", restartBackoff: true, wake });
      expect(dials()).toBe(4);
      h.disconnect({ code: 1013 });
      await Bun.sleep(15);
      expect(dials()).toBe(4);
      const state = h.client.getConnectionState();
      // The notification starts a new wake; focus preserves the first passive failure.
      expect(state.status === "disconnected" && Date.parse(state.nextRetryAt!) - now).toBe(
        trigger === "focus" ? 750 : 375,
      );
      // A wall-clock correction must leave the interrupt interval on the monotonic clock.
      now -= 60_000;
      monotonic += 1_100;
      h.client.ensureConnected({ reason: "host_open", restartBackoff: true, wake });
      h.open();
      expect(dials()).toBe(5);
      expect(h.client.isConnected).toBe(true);
    } finally {
      await h.client.close();
      clock.mockRestore();
      elapsed.mockRestore();
      random.mockRestore();
    }
  },
);

test.each(["focus", "notification"] as const)(
  "brief hello admissions after %s do not rearm focus and host-open interrupts",
  async (trigger) => {
    let now = 0;
    const elapsed = spyOn(performance, "now").mockImplementation(() => now);
    const transitions: object[] = [];
    const h = connection({ reconnect: true, logger: recordTransitions(transitions) });
    const dials = () =>
      transitions.filter((entry) => Reflect.get(entry, "event") === "CONNECT_REQUEST").length;
    try {
      await h.establish();
      h.disconnect({ code: 1000 });
      const wake = {};
      h.client.ensureConnected({ reason: trigger, restartBackoff: true, wake });
      h.open();
      expect(h.client.isConnected).toBe(true);
      h.disconnect({ code: 1000 });
      for (let burst = 0; burst < 5; burst++) {
        now += 180;
        h.client.ensureConnected({ reason: "focus", restartBackoff: true, wake });
        h.client.ensureConnected({ reason: "host_open", restartBackoff: true, wake });
        h.client.ensureConnected({ reason: "notification", restartBackoff: true, wake });
        if (h.client.getConnectionState().status === "connecting") {
          h.open();
          h.disconnect({ code: 1000 });
        }
      }
      expect(dials()).toBe(2);
      h.client.ensureConnected({ reason: "system_resume", resume: true, wake: {} });
      expect(dials()).toBe(3);
    } finally {
      await h.client.close();
      elapsed.mockRestore();
    }
  },
);

test.each(["cooldown", "earlier dial"])(
  "a new explicit session gets one adopted-client check: %s",
  async (check) => {
    let elapsed = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => elapsed);
    const random = spyOn(Math, "random").mockReturnValue(0);
    const transitions: object[] = [];
    const h = connection({
      reconnect: true,
      quickForegroundRetry: true,
      logger: recordTransitions(transitions),
    });
    const dials = () =>
      transitions.filter((entry) => Reflect.get(entry, "event") === "CONNECT_REQUEST").length;
    const wake = {};
    const select = (target: string) =>
      h.client.ensureConnected({ reason: "host_open", restartBackoff: true, wake, target });
    try {
      await h.establish();
      h.disconnect({ code: 1000 });
      select("session:first");
      h.disconnect({ code: 1013 });
      await Bun.sleep(20);
      expect(dials()).toBe(3);
      h.disconnect({ code: 1013 });
      elapsed = 500;
      select("session:first");
      select("session:second");
      select("session:third");
      expect(dials()).toBe(3);
      if (check === "earlier dial") {
        h.client.ensureConnected({ reason: "retry" });
        expect(dials()).toBe(4);
        h.disconnect({ code: 1013 });
      }
      elapsed = 1_000;
      await Bun.sleep(620);
      expect(dials()).toBe(4);
      if (check === "cooldown") h.disconnect({ code: 1013 });
      await Bun.sleep(30);
      expect(dials()).toBe(4);
    } finally {
      await h.client.close();
      random.mockRestore();
      clock.mockRestore();
    }
  },
);

test("mobile prolonged-offline backoff uses monotonic age across a wall-clock rollback", async () => {
  let wallMs = 5_000_000;
  let monotonicMs = 0;
  const wall = spyOn(Date, "now").mockImplementation(() => wallMs);
  const monotonic = spyOn(performance, "now").mockImplementation(() => monotonicMs);
  const random = spyOn(Math, "random").mockReturnValue(0.5);
  const h = connection({
    reconnect: true,
    reconnectPolicy: {
      maxDelayMs: 30_000,
      prolongedOffline: { afterMs: 120_000, maxDelayMs: 300_000 },
    },
  });
  try {
    await h.establish();
    h.disconnect({ code: 1000 });
    const wake = {};
    for (let attempt = 0; attempt < 10; attempt++) {
      monotonicMs += 25_000;
      wallMs += 25_000;
      h.client.ensureConnected({ reason: "host_open", restartBackoff: true, wake });
      h.disconnect({ code: 1013 });
    }
    const delay = () => {
      const state = h.client.getConnectionState();
      expect(state.status).toBe("disconnected");
      return state.status === "disconnected" ? Date.parse(state.nextRetryAt!) - wallMs : 0;
    };
    expect(delay()).toBe(225_000);
    monotonicMs += 25_000;
    wallMs -= 3_600_000;
    h.client.ensureConnected({ reason: "host_open", restartBackoff: true, wake });
    h.disconnect({ code: 1013 });
    expect(delay()).toBe(225_000);
  } finally {
    await h.client.close();
    wall.mockRestore();
    monotonic.mockRestore();
    random.mockRestore();
  }
});

test("a quick retry that admits and closes cannot rearm the same wake after one second", async () => {
  let now = 10_000;
  let elapsed = 0;
  const wall = spyOn(Date, "now").mockImplementation(() => now);
  const monotonic = spyOn(performance, "now").mockImplementation(() => elapsed);
  const random = spyOn(Math, "random").mockReturnValue(0);
  const quick = Promise.withResolvers<void>();
  const h = connection({
    reconnect: true,
    quickForegroundRetry: true,
    logger: {
      ...recordTransitions([]),
      debug(fields, event) {
        if (
          event === "DaemonClientAttemptStarted" &&
          Reflect.get(fields, "reason") === "quick_retry"
        )
          quick.resolve();
      },
    },
  });
  try {
    await h.establish();
    h.disconnect({ code: 1000 });
    const wake = {};
    h.client.ensureConnected({ reason: "host_open", restartBackoff: true, wake });
    h.disconnect({ code: 1006 });
    await quick.promise;
    h.open();
    expect(h.client.isConnected).toBe(true);
    h.disconnect({ code: 1000 });
    now += 1_001;
    elapsed += 1_001;
    h.client.ensureConnected({ reason: "host_open", restartBackoff: true, wake });
    expect(h.client.getConnectionState().status).toBe("connecting");
    h.disconnect({ code: 1006 });
    const sameWake = h.client.getConnectionState();
    // The ordinary ladder's third step, not a quick retry, which waits 0 ms at this jitter.
    expect(sameWake.status === "disconnected" && Date.parse(sameWake.nextRetryAt!) - now).toBe(750);
    h.client.ensureConnected({ reason: "system_resume", resume: true, wake: {} });
    h.disconnect({ code: 1006 });
    const nextWake = h.client.getConnectionState();
    expect(nextWake.status === "disconnected" && Date.parse(nextWake.nextRetryAt!) - now).toBe(0);
  } finally {
    await h.client.close();
    random.mockRestore();
    monotonic.mockRestore();
    wall.mockRestore();
  }
});

test("host-open joins a pending handshake without starting another dial", async () => {
  const transitions: object[] = [];
  const h = connection({ reconnect: true, logger: recordTransitions(transitions) });
  try {
    const connecting = h.client.connect();
    h.client.ensureConnected({ reason: "host_open", restartBackoff: true, wake: {} });
    expect(
      transitions.filter((entry) => Reflect.get(entry, "event") === "CONNECT_REQUEST"),
    ).toHaveLength(1);
    h.open();
    await connecting;
    expect(h.client.isConnected).toBe(true);
  } finally {
    await h.client.close();
  }
});

test("the authenticated hello has its own deadline after WebSocket open", async () => {
  const h = connection({ acknowledgeHello: false, connectTimeoutMs: 2_000, helloTimeoutMs: 10 });
  try {
    const pending = h.client.connect().catch((error: unknown) => error);
    h.open();
    expect(h.sent.filter((frame) => frame.type === "hello")).toHaveLength(1);
    await expect(pending).resolves.toMatchObject({ message: "Hello timed out" });
    expect(h.closes).toContainEqual({ code: 1001, reason: "Hello timed out" });
  } finally {
    await h.client.close();
  }
});

test("foreground spends none of an armed reconnect backoff", async () => {
  const h = connection({ reconnect: true });
  try {
    await h.establish();
    h.disconnect({ code: 1006 });
    expect(h.client.getConnectionState()).toMatchObject({ status: "disconnected" });
    h.client.ensureConnected({ resume: true, restartBackoff: true });
    expect(h.client.getConnectionState()).toMatchObject({ status: "connecting", attempt: 0 });
    h.open();
    expect(h.client.isConnected).toBe(true);
  } finally {
    await h.client.close();
  }
});

test("foreground gets a fresh deadline after an ordinary verification or another suspension", async () => {
  const h = connection({ reconnect: true });
  try {
    await h.establish();
    h.client.ensureConnected({ verify: true });
    h.client.ensureConnected({ resume: true });
    h.client.ensureConnected({ resume: true });
    expect(h.sent.filter((frame) => frame.message?.type === "ping")).toHaveLength(2);
    h.client.setSuspendDetection(false, { verifyBeforeReconnect: true });
    h.client.setSuspendDetection(true, { verifyBeforeReconnect: true });
    h.client.ensureConnected({ resume: true });
    expect(h.sent.filter((frame) => frame.message?.type === "ping")).toHaveLength(3);
    expect(h.sent.filter((frame) => frame.type === "hello")).toHaveLength(1);
  } finally {
    await h.client.close();
  }
});

test.each(["reply", "timeout"] as const)(
  "a foreground check spanning another suspension starts fresh when its %s arrives first",
  async (first) => {
    let now = 1_000_000;
    // The spy goes on after the fake timers: Bun 1.5's fake timers fake Date.now too, and a spy
    // installed first would be replaced by the fake clock, so `now` would not move the suspension check.
    jest.useFakeTimers();
    const clock = spyOn(Date, "now").mockImplementation(() => now);
    const h = connection({ reconnect: true });
    const answer = () => h.answerPing(now);
    const turns = async () => {
      for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    };
    try {
      h.client.setSuspendDetection(true, { verifyBeforeReconnect: true });
      await h.establish();
      h.client.ensureConnected({ resume: true });
      now += 30_000;
      if (first === "reply") {
        answer();
        jest.advanceTimersByTime(10);
      } else jest.advanceTimersByTime(10_100);
      await turns();
      expect(h.client.isConnected).toBe(true);
      expect(h.sent.filter((frame) => frame.message?.type === "ping")).toHaveLength(2);
      answer();
      expect(h.sent.filter((frame) => frame.type === "hello")).toHaveLength(1);
    } finally {
      await h.client.close();
      clock.mockRestore();
      jest.useRealTimers();
    }
  },
  15_000,
);

test.each([60_000, 10 * 60_000, 5 * 60 * 60_000])(
  "resume immediately replaces a socket silent for %ims with the suspended reason",
  async (silenceMs) => {
    let now = 1_000_000;
    const clock = spyOn(Date, "now").mockImplementation(() => now);
    const transitions: object[] = [];
    const h = connection({
      reconnect: true,
      logger: recordTransitions(transitions),
    });
    try {
      await h.establish();
      const pending = h.client.ping({ timeoutMs: 60_000 }).catch((error: unknown) => error);
      h.client.setSuspendDetection(false, { verifyBeforeReconnect: true });
      now += silenceMs;
      h.client.ensureConnected({ verify: true, restartBackoff: true, resume: true });
      expect(h.client.getConnectionState().status).toBe("connecting");
      expect(transitions).toContainEqual(expect.objectContaining({ reasonCode: "suspended" }));
      expect(await pending).toMatchObject({ code: "DAEMON_CONNECTION_LOST" });
      h.open();
      expect(h.client.isConnected).toBe(true);
      expect(h.sent.filter((frame) => frame.type === "hello")).toHaveLength(2);
    } finally {
      await h.client.close();
      clock.mockRestore();
    }
  },
);

test("a reset during foreground verification reconnects without the normal backoff", async () => {
  let reset = false;
  const h = connection({
    reconnect: true,
    onSend(message) {
      if (reset && message.type === "ping")
        queueMicrotask(() => h.disconnect({ code: 1006, reason: "Daemon reaped the socket" }));
    },
  });
  try {
    await h.establish();
    h.client.setSuspendDetection(false, { verifyBeforeReconnect: true });
    reset = true;
    const started = performance.now();
    h.client.ensureConnected({ verify: true, restartBackoff: true, resume: true });
    await Bun.sleep(20);
    expect(h.client.getConnectionState().status).toBe("connecting");
    h.open();
    expect(h.client.isConnected).toBe(true);
    expect(performance.now() - started).toBeLessThan(250);
  } finally {
    await h.client.close();
  }
});

test.each([
  [
    "a parsed future-version frame",
    (h: ReturnType<typeof connection>) => h.receive({ type: "future.version.event", payload: {} }),
    true,
  ],
  [
    "a binary file frame",
    (h: ReturnType<typeof connection>) =>
      h.binary(encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "none" })),
    true,
  ],
  ["an envelope pong", (h: ReturnType<typeof connection>) => h.pong(), false],
  [
    "a binary pong",
    (h: ReturnType<typeof connection>) => h.binary(new TextEncoder().encode('{"type":"pong"}')),
    false,
  ],
] as const)(
  "verification keeps a socket that received %s only if it is session traffic",
  async (_name, deliver, keeps) => {
    jest.useFakeTimers();
    const h = connection({
      reconnect: true,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    });
    try {
      await h.establish();
      h.client.ensureConnected({ verify: true });
      expect(h.sent.filter((frame) => frame.message?.type === "ping")).toHaveLength(1);
      deliver(h);
      jest.advanceTimersByTime(3_500);
      for (let turn = 0; turn < 10; turn++) await Promise.resolve();
      if (keeps) expect(h.closes).toEqual([]);
      else
        expect(h.closes).toContainEqual({ code: 1001, reason: "Connection verification failed" });
    } finally {
      await h.client.close();
      jest.useRealTimers();
    }
  },
);

test("resume probes recently active stable sockets without replacing them, and ignores closed clients", async () => {
  let now = 1_000_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const h = connection({ reconnect: true });
  try {
    await h.establish();
    // Keep receiving after the recovery window; activity tracking must outlive backoff reset.
    for (let tick = 0; tick < 12; tick++) {
      now += 10_000;
      h.pong();
    }
    // Native foreground may land anywhere between the healthy 10-second heartbeats.
    now += 6_000;
    h.client.ensureConnected({ resume: true });
    h.client.ensureConnected({ resume: true });
    expect(h.client.isConnected).toBe(true);
    expect(h.sent.filter((frame) => frame.type === "hello")).toHaveLength(1);
    expect(h.sent.filter((frame) => frame.message?.type === "ping")).toHaveLength(1);
    h.answerPing(now);
    await h.client.close();
    h.client.ensureConnected({ resume: true });
    expect(h.client.getConnectionState().status).toBe("disposed");
    expect(h.sent.filter((frame) => frame.type === "hello")).toHaveLength(1);
  } finally {
    await h.client.close();
    clock.mockRestore();
  }
});

test("a plain client does not negotiate protocol capabilities", async () => {
  const h = connection();
  try {
    await h.establish();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).not.toHaveProperty("capabilities");
  } finally {
    await h.client.close();
  }
});

test("heartbeats preserve the desktop completion recipient capability", async () => {
  const h = connection();
  try {
    await h.establish();
    const heartbeat = {
      deviceType: "web" as const,
      lastActivityAt: new Date().toISOString(),
      appVisible: true,
      completionNotifications: true,
    };
    h.client.sendHeartbeat(heartbeat);
    expect(h.sent.at(-1)?.message).toMatchObject({
      type: "client_heartbeat",
      completionNotifications: true,
    });
    expect(h.sent.at(-1)?.message).not.toHaveProperty("focusedTerminalId");
  } finally {
    await h.client.close();
  }
});

test("local listeners create no demand before or after reconnect", async () => {
  const h = connection();
  try {
    await h.establish();
    const off = h.client.on("status", () => {});
    h.disconnect();
    await h.establish();
    expect(h.sent.filter((frame) => frame.type === "session")).toEqual([]);
    off();
  } finally {
    await h.client.close();
  }
});

test("failed file bootstrap reports the domain error without reconnecting or retaining a route", async () => {
  const h = connection();
  try {
    await h.establish();
    const observed = h.client.observeFile({ cwd: "/folder", path: "missing" });
    const request = h.sent.at(-1)!.message!;
    h.receive({
      type: "rpc_error",
      payload: {
        requestId: request.requestId,
        requestType: "fs.file.subscribe.request",
        code: "access_denied",
        error: "File not found",
      },
    });
    await expect(observed.ready).rejects.toThrow("File not found");
    await observed.release();
    expect(observed.subscriptionId).toBeNull();
    expect(h.client.isConnected).toBe(true);
    expect(
      h.sent.filter((frame) => frame.message?.type === "subscription.release.request"),
    ).toEqual([]);
  } finally {
    await h.client.close();
  }
});

test("closing a client with a subscription release in flight reports only the disposal", async () => {
  const h = connection({ acknowledgeReleases: false });
  await h.establish();
  const observed = h.client.observeFile({ cwd: "/folder", path: "file.txt" });
  h.receive({
    type: "fs.file.subscribe.response",
    payload: {
      requestId: h.sent.at(-1)!.message!.requestId,
      subscriptionId: "file-owner",
      initial: { status: "missing", cwd: "/folder", path: "file.txt" },
    },
  });
  await observed.ready;

  // The host runtime releases its handlers and closes the previous client without waiting.
  const release = observed.release().catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(h.sent.at(-1)!.message!.type).toBe("subscription.release.request");

  const statuses: string[] = [];
  h.client.subscribeConnectionStatus((state) => statuses.push(state.status));
  statuses.length = 0; // the current state replays on subscribe
  await h.client.close();
  await release;
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(statuses).toEqual(["disposed"]);
  expect(h.client.lastError).toBeNull();
});

test("subscribeFile returns its initial version without calling the change callback", async () => {
  const h = connection();
  try {
    await h.establish();
    const changes: unknown[] = [];
    const initial = { status: "missing" as const, cwd: "/repo", path: "file.txt" };
    const subscribing = h.client.subscribeFile({ cwd: "/repo", path: "file.txt" }, (value) =>
      changes.push(value),
    );
    h.receive({
      type: "fs.file.subscribe.response",
      payload: {
        requestId: h.sent.at(-1)!.message!.requestId,
        subscriptionId: "file-owner",
        initial,
      },
    });
    const file = await subscribing;
    expect(file.initial).toEqual(initial);
    expect(changes).toEqual([]);
    const version = {
      status: "ready",
      kind: "text",
      mimeType: "text/plain",
      cwd: "/repo",
      path: "file.txt",
      size: 1,
      modifiedAt: "2026-09-11T00:00:00Z",
    };
    h.receive({ type: "fs.file.update", payload: { subscriptionId: "file-owner", version } });
    expect(changes).toEqual([version]);
    await file.unsubscribe();
  } finally {
    await h.client.close();
  }
});

test("password admission preserves typed failures for connection probes", async () => {
  const { DaemonAuthenticationError, getDaemonAuthFailureReason } = await import("./daemon-client");
  expect(getDaemonAuthFailureReason(new DaemonAuthenticationError("password_required"))).toBe(
    "password_required",
  );
  expect(getDaemonAuthFailureReason(new DaemonAuthenticationError("incorrect_password"))).toBe(
    "incorrect_password",
  );
  expect(getDaemonAuthFailureReason(new Error("network failure"))).toBeNull();
});

const fileMetadata = {
  mime: "application/octet-stream",
  encoding: "binary" as const,
  modifiedAt: "2026-11-08T00:00:00Z",
  revision: "revision-1",
};

function beginFile(h: ReturnType<typeof connection>, requestId: string, size: number) {
  h.binary(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileBegin,
      requestId,
      metadata: { ...fileMetadata, size },
    }),
  );
}
function fileChunk(h: ReturnType<typeof connection>, requestId: string, payload: number[]) {
  h.binary(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileChunk,
      requestId,
      payload: new Uint8Array(payload),
    }),
  );
}
function endFile(h: ReturnType<typeof connection>, requestId: string) {
  h.binary(encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId }));
}

test("interleaved binary reads keep bytes and metadata with their request and notify before resolving", async () => {
  const h = connection();
  const order: string[] = [];
  h.client.subscribeRawMessages((message) => {
    if (message.type === "file_explorer_response") order.push(`raw:${message.payload.requestId}`);
  });
  h.client.on("file_explorer_response", (message) =>
    order.push(`typed:${message.payload.requestId}`),
  );
  try {
    await h.establish();
    const first = h.client.readFile("/folder", "a.bin", "file-a").then((result) => {
      order.push("done:file-a");
      return result;
    });
    const second = h.client.readFile("/folder", "b.bin", "file-b");
    beginFile(h, "file-a", 3);
    beginFile(h, "file-b", 2);
    fileChunk(h, "file-a", [0, 255]);
    fileChunk(h, "file-b", [128, 13]);
    fileChunk(h, "file-a", [10]);
    endFile(h, "file-b");
    endFile(h, "file-a");
    expect(await first).toEqual({
      mime: fileMetadata.mime,
      modifiedAt: fileMetadata.modifiedAt,
      revision: fileMetadata.revision,
      bytes: new Uint8Array([0, 255, 10]),
      size: 3,
      path: "a.bin",
      kind: "binary",
    });
    expect(await second).toMatchObject({
      bytes: new Uint8Array([128, 13]),
      size: 2,
      path: "b.bin",
    });
    expect(order.indexOf("raw:file-a")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("typed:file-a")).toBeGreaterThan(order.indexOf("raw:file-a"));
    expect(order.indexOf("done:file-a")).toBeGreaterThan(order.indexOf("typed:file-a"));
  } finally {
    await h.client.close();
  }
});

test("a processed file completion survives an immediate disconnect while unfinished reads reject", async () => {
  const h = connection();
  try {
    await h.establish();
    const completed = h.client.readFile("/folder", "done.bin", "completed");
    const unfinished = h.client.readFile("/folder", "pending.bin", "unfinished");
    void unfinished.catch(() => {});
    beginFile(h, "completed", 1);
    fileChunk(h, "completed", [42]);
    endFile(h, "completed");
    h.disconnect();
    expect(await completed).toMatchObject({ bytes: new Uint8Array([42]), path: "done.bin" });
    await expect(unfinished).rejects.toThrow("Transport closed");
  } finally {
    await h.client.close();
  }
});

test("incomplete reads reject only their request and dispose state before that ID is reused", async () => {
  const h = connection();
  let responses = 0;
  h.client.subscribeRawMessages((message) => {
    if (message.type === "file_explorer_response") responses++;
  });
  try {
    await h.establish();
    const broken = h.client.readFile("/folder", "bad.bin", "bad");
    void broken.catch(() => {});
    beginFile(h, "bad", 2);
    fileChunk(h, "bad", [1]);
    endFile(h, "bad");
    await expect(broken).rejects.toThrow("File transfer incomplete: expected 2 bytes, received 1.");
    fileChunk(h, "bad", [2]);
    endFile(h, "bad");
    beginFile(h, "unknown", 0);
    endFile(h, "unknown");
    expect(responses).toBe(0);
    const empty = h.client.readFile("/folder", "empty.bin", "bad");
    fileChunk(h, "bad", [3]);
    endFile(h, "bad");
    expect(responses).toBe(0);
    beginFile(h, "bad", 0);
    endFile(h, "bad");
    expect(await empty).toMatchObject({ bytes: new Uint8Array(), size: 0, path: "empty.bin" });
    expect(responses).toBe(1);
  } finally {
    await h.client.close();
  }
});

test("JSON failures, missing binary results and timeouts clean up pending reads", async () => {
  const h = connection();
  try {
    await h.establish();
    for (const error of ["File not found", null]) {
      const pending = h.client.readFile("/folder", "file.bin", "json-result");
      h.receive({
        type: "file_explorer_response",
        payload: {
          cwd: "/folder",
          path: "file.bin",
          mode: "file",
          directory: null,
          file: null,
          error,
          requestId: "json-result",
        },
      });
      await expect(pending).rejects.toThrow(
        error ?? "File transfer did not include binary content.",
      );
    }
    const timedOut = h.client.readFile("/folder", "file.bin", "expired", undefined, 10);
    await expect(timedOut).rejects.toMatchObject({
      code: "DAEMON_REQUEST_TIMEOUT",
      message: "No response to file_explorer_request after 10ms",
    });
    beginFile(h, "expired", 1);
    fileChunk(h, "expired", [1]);
    endFile(h, "expired");
    const next = h.client.readFile("/folder", "next.bin", "expired");
    beginFile(h, "expired", 0);
    endFile(h, "expired");
    expect(await next).toMatchObject({ bytes: new Uint8Array(), path: "next.bin" });
  } finally {
    await h.client.close();
  }
});

test("binary reads are registered before a synchronous response during send", async () => {
  const h = connection({
    onSend(request, receive) {
      if (request.type !== "file_explorer_request") return;
      const requestId = String(request.requestId);
      receive(
        encodeFileTransferFrame({
          opcode: FileTransferOpcode.FileBegin,
          requestId,
          metadata: { ...fileMetadata, size: 0 },
        }),
      );
      receive(encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId }));
    },
  });
  try {
    await h.establish();
    expect(
      await h.client.readFile("/folder", "immediate.bin", "immediate", undefined, 50),
    ).toMatchObject({ bytes: new Uint8Array(), path: "immediate.bin" });
  } finally {
    await h.client.close();
  }
});

test("a JSON failure followed by queued binary completion cannot leak bytes into a reused request ID", async () => {
  const h = connection();
  const reply = (error: string | null) =>
    h.receive({
      type: "file_explorer_response",
      payload: {
        cwd: "/folder",
        path: "file.bin",
        mode: "file",
        directory: null,
        file: null,
        error,
        requestId: "reused",
      },
    });
  try {
    await h.establish();
    const failed = h.client.readFile("/folder", "file.bin", "reused");
    reply("File revoked");
    beginFile(h, "reused", 1);
    fileChunk(h, "reused", [99]);
    endFile(h, "reused");
    await expect(failed).rejects.toThrow("File revoked");
    const next = h.client.readFile("/folder", "new.bin", "reused");
    reply(null);
    await expect(next).rejects.toThrow("File transfer did not include binary content.");
  } finally {
    await h.client.close();
  }
});

// Two Devices pages can be mounted on one client, as when the Command Center pushes a second one.
// The daemon keeps one list per socket, so the client shares one subscription between them.
test("observers of connected clients share one subscription until the last releases it", async () => {
  const h = connection({
    onSend(request, receive) {
      if (request.type !== "daemon.clients.subscribe.request") return;
      receive(
        JSON.stringify({
          type: "session",
          message: {
            type: "daemon.clients.subscribe.response",
            payload: { requestId: request.requestId, subscriptionId: "clients-1", clients: [] },
          },
        }),
      );
    },
  });
  const phone: ConnectedClient = {
    id: "phone",
    current: false,
    name: "Phone",
    platform: "ios",
    osVersion: null,
    clientType: "mobile",
    appVersion: null,
    route: "lan",
    encrypted: true,
    permissions: ["daemon.read"],
    connectedAt: 1,
    sockets: 1,
  };
  const changed = (clients: ConnectedClient[]) =>
    h.receive({
      type: "daemon.clients.changed",
      payload: { subscriptionId: "clients-1", clients },
    });
  const requests = (type: string) => h.sent.filter((frame) => frame.message?.type === type);
  const seen = { first: [] as number[], second: [] as number[] };
  const observer = (into: number[]) => ({
    snapshot: () => {},
    update: (message: SessionOutboundMessage) => {
      if (message.type === "daemon.clients.changed") into.push(message.payload.clients.length);
    },
  });
  await h.establish();
  try {
    const first = h.client.observeConnectedClients();
    first.subscribe(observer(seen.first));
    const second = h.client.observeConnectedClients();
    second.subscribe(observer(seen.second));
    await second.ready;
    expect(requests("daemon.clients.subscribe.request")).toHaveLength(1);

    changed([phone]);
    await first.release();
    expect(requests("subscription.release.request")).toHaveLength(0);
    changed([phone, { ...phone, id: "tablet" }]);
    expect(seen).toEqual({ first: [1], second: [1, 2] });

    await second.release();
    expect(requests("subscription.release.request")).toMatchObject([
      { message: { subscriptionId: "clients-1" } },
    ]);
    // The next page starts a fresh subscription.
    await h.client.observeConnectedClients().ready;
    expect(requests("daemon.clients.subscribe.request")).toHaveLength(2);
  } finally {
    await h.client.close();
  }
});
test("a refused connected-clients subscription is not shared with the next caller", async () => {
  const h = connection();
  await h.establish();
  try {
    const refused = h.client.observeConnectedClients();
    h.receive({
      type: "rpc_error",
      payload: {
        requestId: h.sent.at(-1)?.message?.requestId,
        requestType: "daemon.clients.subscribe.request",
        code: "access_denied",
        error: "Missing daemon.read",
      },
    });
    await expect(refused.ready).rejects.toThrow("Missing daemon.read");
    h.client.observeConnectedClients();
    expect(
      h.sent.filter((frame) => frame.message?.type === "daemon.clients.subscribe.request"),
    ).toHaveLength(2);
    await refused.release();
  } finally {
    await h.client.close();
  }
});

// A Devices page open across a reconnect keeps its list: the shared subscription asks again on the
// new socket. A replay the daemon refuses, as after the connection lost daemon.read, ends it: the
// open page hears the refusal, and the next page asks afresh instead of joining a dead list.
test("a connected-clients subscription asks again after a reconnect, and a refused replay is not shared", async () => {
  let refuse = false;
  let issued = 0;
  const subscribes: { count: number; resolve: () => void }[] = [];
  /** Resolves once the client has sent `count` subscribe requests in all. */
  const subscribed = (count: number) =>
    issued >= count
      ? Promise.resolve()
      : new Promise<void>((resolve) => subscribes.push({ count, resolve }));
  const h = connection({
    onSend(request, receive) {
      if (request.type !== "daemon.clients.subscribe.request") return;
      issued += 1;
      const message = refuse
        ? {
            type: "rpc_error",
            payload: {
              requestId: request.requestId,
              requestType: "daemon.clients.subscribe.request",
              code: "access_denied",
              error: "Missing daemon.read",
            },
          }
        : {
            type: "daemon.clients.subscribe.response",
            payload: {
              requestId: request.requestId,
              subscriptionId: `clients-${issued}`,
              clients: [],
            },
          };
      receive(JSON.stringify({ type: "session", message }));
      for (const waiter of subscribes.filter((entry) => issued >= entry.count)) {
        subscribes.splice(subscribes.indexOf(waiter), 1);
        waiter.resolve();
      }
    },
  });
  const requests = () =>
    h.sent.filter((frame) => frame.message?.type === "daemon.clients.subscribe.request");
  const lengths: number[] = [];
  const refused = Promise.withResolvers<unknown>();
  await h.establish();
  try {
    const devices = h.client.observeConnectedClients();
    devices.subscribe({
      snapshot: () => {},
      update: (message: SessionOutboundMessage) => {
        if (message.type === "daemon.clients.changed") lengths.push(message.payload.clients.length);
      },
      error: (error) => refused.resolve(error),
    });
    await devices.ready;

    h.disconnect();
    await h.establish();
    await subscribed(2);
    expect(requests()).toHaveLength(2);
    h.receive({
      type: "daemon.clients.changed",
      payload: { subscriptionId: "clients-2", clients: [] },
    });
    expect(lengths).toEqual([0]);

    refuse = true;
    h.disconnect();
    await h.establish();
    await subscribed(3);
    // The client's own observer, registered first, has dropped the shared entry by now.
    expect(await refused.promise).toMatchObject({
      message: expect.stringContaining("daemon.read"),
    });
    refuse = false;
    const next = h.client.observeConnectedClients();
    expect(requests()).toHaveLength(4);
    await next.ready;
    await next.release();
    await devices.release();
  } finally {
    await h.client.close();
  }
});

test("native failures carry their request host and only native answers prove recovery", async () => {
  const answers: unknown[] = [];
  let unavailable = true;
  const h = connection({
    logger: {
      debug(fields, message) {
        if (message === "Upstream answered") answers.push(fields);
      },
      info() {},
      warn() {},
      error() {},
    },
    onSend(request, receive) {
      if (request.type !== "opencode.call.request") return;
      receive(
        JSON.stringify({
          type: "session",
          message: {
            type: "opencode.call.response",
            payload: {
              requestId: request.requestId,
              status: unavailable ? 0 : 403,
              headers: {},
              body: { encoding: "empty" },
              error: unavailable
                ? { code: "opencode_unavailable", message: "OpenCode is unavailable" }
                : null,
            },
          },
        }),
      );
    },
  });
  await h.establish();
  try {
    const request = { method: "GET", path: "/api/session" } as const;
    await expect(h.client.opencode.call(request)).rejects.toMatchObject({
      code: "opencode_unavailable",
      serverId: "test",
    });
    expect(answers).toHaveLength(0);
    unavailable = false;
    await expect(h.client.opencode.call(request)).resolves.toMatchObject({ status: 403 });
    expect(answers).toEqual([{ service: "opencode" }]);
  } finally {
    await h.client.close();
  }
});

test("lost native action replies retain the request host after transport teardown", async () => {
  const h = connection();
  await h.establish();
  try {
    const action = h.client.opencode.call({ method: "POST", path: "/api/session" });
    h.disconnect({ code: 1006 });
    await expect(action).rejects.toMatchObject({ code: "connection_lost", serverId: "test" });
  } finally {
    await h.client.close();
  }
});

test("a saved host's client refuses another daemon at its address and sends it nothing queued", async () => {
  let answeringServerId = "srv_saved";
  const transports: Array<{
    frames: Array<{ type: string; message?: { type: string } }>;
    open(): void;
    drop(): void;
    answer(): void;
  }> = [];
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "test",
    reconnect: { enabled: true, baseDelayMs: 1, maxDelayMs: 1 },
    transportFactory: () => {
      let receive = (_data: string) => {};
      let open = () => {};
      let closed = (_event?: unknown) => {};
      const frames: Array<{ type: string; message?: { type: string } }> = [];
      transports.push({
        frames,
        open: () => open(),
        drop: () => closed({ code: 1006, reason: "Abnormal closure" }),
        answer: () =>
          receive(
            JSON.stringify({
              type: "session",
              message: {
                type: "status",
                payload: {
                  permissions: ["daemon.read"],
                  status: "server_info",
                  serverId: answeringServerId,
                  hostname: null,
                  version: null,
                },
              },
            }),
          ),
      });
      return {
        send(data) {
          frames.push(JSON.parse(String(data)));
        },
        close() {},
        onMessage(handler) {
          receive = (data) => handler(data, false);
          return () => {};
        },
        onOpen(handler) {
          open = handler;
          return () => {};
        },
        onClose(handler) {
          closed = handler;
          return () => {};
        },
        onError() {
          return () => {};
        },
      };
    },
  });
  const attempt = async (index: number) => {
    while (transports.length <= index) await Bun.sleep(2);
    transports[index]!.open();
    return transports[index]!;
  };
  client.expectServerId("srv_saved");
  try {
    const connecting = client.connect();
    (await attempt(0)).answer();
    await connecting;
    expect(client.getConnectionState().status).toBe("connected");

    // Another daemon now answers at the saved address.
    answeringServerId = "srv_other";
    transports[0]!.drop();
    const replaced = await attempt(1);
    expect(client.getConnectionState().status).toBe("connecting");
    const queued = client.getMachineIcon("a").then(
      () => "sent",
      (error: unknown) => error,
    );
    replaced.answer();
    expect(replaced.frames.map((frame) => frame.message?.type ?? frame.type)).toEqual(["hello"]);
    expect(await queued).toBeInstanceOf(Error);
    expect(client.getConnectionState().status).toBe("disconnected");
    expect(client.serverMismatch).toBe(true);
    expect(client.lastError).toBe("This address reached another daemon (srv_other).");

    // The saved daemon comes back.
    answeringServerId = "srv_saved";
    (await attempt(2)).answer();
    expect(client.getConnectionState().status).toBe("connected");
    expect(client.serverMismatch).toBe(false);
  } finally {
    await client.close();
  }
});

test("a correlated restart acknowledgement settles before disconnect", async () => {
  const h = connection();
  await h.establish();
  try {
    const request = h.client.restartServer();
    void request.catch(() => undefined);
    const requestId = h.sent.at(-1)!.message!.requestId;
    const status = "restart_requested";
    h.receive({
      type: "status",
      payload: { status, requestId: "another-request", clientId: "test" },
    });
    h.receive({ type: "status", payload: { status, requestId, clientId: "test" } });
    h.disconnect({ code: 1006 });
    expect(await request).toMatchObject({ status, requestId });
  } finally {
    await h.client.close();
  }
});

for (const reader of ["native", "stream"] as const) {
  test(`compressed text frames read in order, and again after a reconnect (${reader})`, async () => {
    const h = connection({ compression: reader, compressFrames: true, reconnect: true });
    try {
      await h.establish();
      expect(h.sent[0]).toMatchObject({ type: "hello", compression: ["deflate"] });
      expect(h.client.getConnectionState().status).toBe("connected");
      expect(h.client.getLastServerInfoMessage()?.serverId).toBe("test");
      const numbers: unknown[] = [];
      h.client.subscribeRawMessages((message) => {
        if (message.type === "status") numbers.push(message.payload.n);
      });
      // Repeated deltas refer back into the frames before them.
      const status = (n: number) => ({
        type: "status",
        payload: { status: "probe", n, text: "x".repeat(400) },
      });
      for (let n = 0; n < 5; n += 1) h.receive(status(n));
      await waitFor(() => expect(numbers).toEqual([0, 1, 2, 3, 4]));
      expect(
        h.compress(JSON.stringify({ type: "session", message: status(5) })).byteLength,
      ).toBeLessThan(40);

      // The new socket's daemon compresses from an empty window.
      h.disconnect({ code: 1006 });
      await h.establish();
      expect(h.transports()).toBe(2);
      expect(h.client.getConnectionState().status).toBe("connected");
      h.receive(status(6));
      await waitFor(() => expect(numbers.at(-1)).toBe(6));
    } finally {
      await h.client.close();
    }
  });

  test(`a compressed frame the client cannot read drops the socket and reconnects (${reader})`, async () => {
    const h = connection({ compression: reader, compressFrames: true, reconnect: true });
    try {
      await h.establish();
      const messages: SessionOutboundMessage[] = [];
      h.client.subscribeRawMessages((message) => messages.push(message));
      const frame = h.compress(
        JSON.stringify({
          type: "session",
          message: { type: "status", payload: { status: "probe" } },
        }),
      );
      frame[5] = frame[5]! ^ 0xff;
      h.raw(frame);
      await waitFor(() =>
        expect(h.closes.at(-1)).toEqual({ code: 1007, reason: "Unreadable frame" }),
      );
      expect(messages).toEqual([]);
      expect(h.client.getConnectionState().status).not.toBe("connected");
    } finally {
      await h.client.close();
    }
  });
}

test("after a frame it cannot read, the client asks its next sockets for plain text", async () => {
  const h = connection({ compression: "native", compressFrames: true, reconnect: true });
  try {
    await h.establish();
    const frame = h.compress(
      JSON.stringify({
        type: "session",
        message: { type: "status", payload: { status: "probe" } },
      }),
    );
    frame[5] = frame[5]! ^ 0xff;
    h.raw(frame);
    await waitFor(() =>
      expect(h.closes.at(-1)).toEqual({ code: 1007, reason: "Unreadable frame" }),
    );
    // A daemon or reader bug that repeats would otherwise drop every socket the same way.
    await h.establish();
    expect(h.transports()).toBe(2);
    const hellos = h.sent.filter((sent) => sent.type === "hello");
    expect(hellos.map((hello) => "compression" in hello)).toEqual([true, false]);
    expect(h.client.getConnectionState().status).toBe("connected");
    const messages: SessionOutboundMessage[] = [];
    h.client.subscribeRawMessages((message) => messages.push(message));
    h.receive({ type: "status", payload: { status: "probe" } });
    expect(messages).toHaveLength(1);
  } finally {
    await h.client.close();
  }
});

test("frames and the close behind a compressed frame wait for its text", async () => {
  const h = connection({ compression: "stream", compressFrames: true, reconnect: true });
  try {
    await h.establish();
    const order: unknown[] = [];
    h.client.subscribeRawMessages((message) => {
      if (message.type === "status") order.push(message.payload.status);
    });
    const message = (status: string) =>
      JSON.stringify({ type: "session", message: { type: "status", payload: { status } } });
    h.raw(h.compress(message("first")));
    h.raw(message("plain"));
    h.raw(h.compress(message("third")));
    h.disconnect({ code: 1006 });
    expect(order).toEqual([]);
    expect(h.client.getConnectionState().status).toBe("connected");
    await waitFor(() => expect(order).toEqual(["first", "plain", "third"]));
    await waitFor(() => expect(h.client.getConnectionState().status).not.toBe("connected"));
  } finally {
    await h.client.close();
  }
});
