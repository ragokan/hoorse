import { type } from "arktype";
import { createLogger, type Logger } from "./logger.js";
import { waitFor } from "../../../../test-utils/bun.js";
import { createRootLogger } from "./logger.js";
import { problemFromPinoLine } from "./problem-log/pino-line.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import {
  BunPhysicalSocket,
  APPLICATION_SOCKET_LEASE_MS,
  MAX_PHYSICAL_SOCKET_BUFFERED_BYTES,
} from "./websocket/physical-socket.js";
import { expect, spyOn, test } from "bun:test";
import { createTestHoorseDaemon, type TestHoorseDaemon } from "./test-utils/hoorse-daemon.js";
import { BunWebSocket } from "./test-utils/bun-websocket.js";
import { WSOutboundMessageSchema, type WSOutboundMessage } from "@hoorse/protocol/messages";
import {
  adler32,
  compressedTextBlocks,
  InflateError,
  readCompressedTextHeader,
} from "@hoorse/protocol/binary-frames/compressed-text";
import { TextFrameWindow } from "@hoorse/protocol/binary-frames/compressed-text-codec";
import { MAX_WEBSOCKET_MESSAGE_BYTES } from "@hoorse/protocol/websocket-message-limit";
import { constants, inflateRawSync } from "node:zlib";

// A synchronous reader over zlib, like the app's native one; the daemon's wire format is the
// protocol's compressed text frame.
function textFrameReader(): (frame: Uint8Array) => string {
  const window = new TextFrameWindow();
  const decoder = new TextDecoder();
  let failed = false;
  return (frame) => {
    if (failed) throw new InflateError("An earlier frame on this socket failed");
    try {
      const { length, checksum } = readCompressedTextHeader(frame, MAX_WEBSOCKET_MESSAGE_BYTES);
      const dictionary = window.dictionary();
      const text = new Uint8Array(
        inflateRawSync(compressedTextBlocks(frame), {
          finishFlush: constants.Z_SYNC_FLUSH,
          ...(dictionary.length > 0 ? { dictionary } : {}),
        }),
      );
      if (text.length !== length) throw new InflateError("Compressed text length mismatch");
      if (adler32(text) !== checksum) throw new InflateError("Compressed text checksum mismatch");
      window.append(text);
      return decoder.decode(text);
    } catch (error) {
      failed = true;
      throw error instanceof InflateError ? error : new InflateError(String(error));
    }
  };
}

const LARGE_REQUEST_BYTES = 512 * 1024;
const BURST_MESSAGE_COUNT =
  Math.ceil(MAX_PHYSICAL_SOCKET_BUFFERED_BYTES / LARGE_REQUEST_BYTES) + 32;
const TEST_TIMEOUT_MS = 30_000;

interface SocketClose {
  code: number;
  reason: string;
}

test(
  "a resumed stale socket is bounded and removed without disrupting its replacement",
  async () => {
    // The daemon's own logger shape: info and above to the destination, warn and above to the
    // problem log Settings shows.
    const lines: string[] = [];
    const problemLines: string[] = [];
    const logger = createRootLogger(undefined, {
      destination: { write: (line: string) => void lines.push(line) },
      problemLog: { recordLine: (line: string) => void problemLines.push(line) },
    });
    const messages = () => lines.map((line) => JSON.parse(line) as { level: number; msg: string });
    const dropEntries = () =>
      messages().filter(
        (message) => message.msg === "Closed a slow client's connection at the outbound limit",
      ).length;
    const sendFailures = () =>
      messages().filter(
        (message) =>
          message.msg === "ws_send_failed" || message.msg === "Failed to emit source frame",
      );
    const daemon = await createTestHoorseDaemon({ logger });
    const original = await connectSocket(daemon.port, "stale-physical-socket");
    let replacement: BunWebSocket | undefined;
    const replacementRoundTrip = (socket: BunWebSocket) =>
      sendAndWait(
        socket,
        { type: "session", message: { type: "ping", requestId: "replacement", clientSentAt: 1 } },
        (message) =>
          message.type === "session" &&
          message.message.type === "pong" &&
          message.message.payload.requestId === "replacement",
      );
    try {
      original.pause();
      replacement = await connectSocket(daemon.port, "stale-physical-socket");
      const originalClose = waitForClose(original);
      for (let index = 0; index < BURST_MESSAGE_COUNT; index += 1) {
        original.send(
          JSON.stringify({
            type: "session",
            message: { type: "ping", requestId: largeRequestId(index), clientSentAt: index },
          }),
        );
      }
      await waitFor(() => expect(dropEntries()).toBe(1), { timeout: 10_000 });
      await replacementRoundTrip(replacement);
      original.resume();
      expect(await originalClose).toEqual({ code: 1006, reason: "" });
      expect(sendFailures()).toEqual([]);
      // A confirmed drop is info: nothing about it reaches the problem log Settings shows.
      expect(problemLines.filter((line) => /outbound limit|slow client/i.test(line))).toEqual([]);
      // An unexpected send failure on an open socket still does.
      logger.warn({ err: new Error("boom") }, "ws_send_failed");
      expect(problemLines.map(problemFromPinoLine)).toContainEqual(
        expect.objectContaining({ level: "warn", message: "ws_send_failed: boom" }),
      );
      await replacementRoundTrip(replacement);
    } finally {
      original.terminate();
      replacement?.terminate();
      await daemon.close();
    }
  },
  TEST_TIMEOUT_MS,
);

async function connectSocket(port: number, clientId: string): Promise<BunWebSocket> {
  // This fixture must fill the physical queue even when its repeated request IDs compress well.
  const socket = new BunWebSocket(`ws://127.0.0.1:${port}/ws`, { perMessageDeflate: false });
  socket.binaryType = "arraybuffer";
  await waitForOpen(socket);
  await sendAndWait(
    socket,
    {
      type: "hello",
      clientId,
      clientType: "browser",
      protocolVersion: 2,
    },
    (message) =>
      message.type === "session" &&
      message.message.type === "status" &&
      message.message.payload.status === "server_info",
  );
  await sendAndWait(socket, { type: "ping" }, (message) => message.type === "pong");
  return socket;
}

function largeRequestId(index: number): string {
  return `${index}:`.padEnd(LARGE_REQUEST_BYTES, "x");
}

function sendAndWait(
  socket: WebSocket,
  message: unknown,
  matches: (message: WSOutboundMessage) => boolean,
): Promise<WSOutboundMessage> {
  const response = waitForMessage(socket, matches);
  socket.send(JSON.stringify(message));
  return response;
}

function waitForOpen(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
}

function waitForClose(socket: WebSocket): Promise<SocketClose> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.removeEventListener("close", onClose);
      reject(new Error("Timed out waiting for WebSocket to close"));
    }, TEST_TIMEOUT_MS);
    const onClose = ({ code, reason }: CloseEvent) => {
      clearTimeout(timeout);
      resolve({ code, reason: reason.toString() });
    };
    socket.addEventListener("close", onClose, { once: true });
  });
}

function waitForMessage(
  socket: WebSocket,
  matches: (message: WSOutboundMessage) => boolean,
): Promise<WSOutboundMessage> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for WebSocket message"));
    }, TEST_TIMEOUT_MS);
    const onMessage = (event: MessageEvent) => {
      const data = typeof event.data === "string" ? event.data : Buffer.from(event.data);
      const parsed = WSOutboundMessageSchema(JSON.parse(data.toString()));
      if (parsed instanceof type.errors || !matches(parsed)) return;
      cleanup();
      resolve(parsed);
    };
    const onClose = () => {
      cleanup();
      reject(new Error("WebSocket closed before the expected message arrived"));
    };
    const cleanup = () => {
      clearTimeout(timeout);
      socket.removeEventListener("message", onMessage);
      socket.removeEventListener("close", onClose);
    };
    socket.addEventListener("message", onMessage);
    socket.addEventListener("close", onClose);
  });
}

test(
  "each client shape gets compression it can read",
  async () => {
    const { default: NodeWebSocket } = await import("ws");
    const { createConnection } = await import("node:net");
    const daemon = await createTestHoorseDaemon();
    // Browsers and OkHttp offer permessage-deflate; React Native's iOS WebSocket offers nothing.
    const shapes = [
      { name: "web, Android or desktop app before 0.8.17", deflate: true, compression: false },
      { name: "web, Android or desktop app", deflate: true, compression: true },
      { name: "iOS app before 0.8.17", deflate: false, compression: false },
      { name: "iOS app", deflate: false, compression: true },
    ];
    try {
      for (const shape of shapes) {
        let received: Buffer[] = [];
        let negotiated = "";
        const socket = new NodeWebSocket(`ws://127.0.0.1:${daemon.port}/ws`, {
          perMessageDeflate: shape.deflate,
          createConnection: () => {
            const tcp = createConnection({ host: "127.0.0.1", port: daemon.port });
            tcp.on("data", (data) =>
              received.push(Buffer.isBuffer(data) ? data : Buffer.from(data)),
            );
            return tcp;
          },
        });
        socket.on("upgrade", (response) => {
          negotiated = String(response.headers["sec-websocket-extensions"] ?? "");
        });
        const readFrame = textFrameReader();
        const frames: { binary: boolean; rsv1: boolean; wire: number; text: string }[] = [];
        socket.on("message", (data: Buffer, isBinary: boolean) => {
          const wire = Buffer.concat(received);
          received = [];
          frames.push({
            binary: isBinary,
            rsv1: (wire[0]! & 0x40) !== 0,
            wire: wire.byteLength,
            text: isBinary ? readFrame(new Uint8Array(data)) : data.toString(),
          });
        });
        const next = async (count: number) => {
          await waitFor(() => expect(frames.length).toBeGreaterThanOrEqual(count), {
            timeout: 5_000,
          });
          return frames[count - 1]!;
        };
        try {
          await new Promise<void>((resolve, reject) => {
            socket.once("open", resolve);
            socket.once("error", reject);
          });
          received = [];
          expect(socket.extensions).toBe(shape.deflate ? "permessage-deflate" : "");
          // Bun's shared compressor, as before: no deflate state per socket.
          if (shape.deflate) expect(negotiated).toContain("server_no_context_takeover");
          socket.send(
            JSON.stringify({
              type: "hello",
              clientId: `compression-${shapes.indexOf(shape)}`,
              clientType: "mobile",
              protocolVersion: 2,
              ...(shape.compression ? { compression: ["deflate", "zstd-later"] } : {}),
            }),
          );
          const serverInfo = await next(1);
          expect(JSON.parse(serverInfo.text).message.payload.status).toBe("server_info");
          const ping = async (requestId: string) => {
            socket.send(JSON.stringify({ type: "session", message: { type: "ping", requestId } }));
            const reply = await next(frames.length + 1);
            expect(JSON.parse(reply.text).message.payload.requestId).toBe(requestId);
            return reply;
          };
          const first = await ping(`delta-${"streamed text ".repeat(20)}-1`);
          const second = await ping(`delta-${"streamed text ".repeat(20)}-2`);
          const large = await ping("file-path-and-host-metadata/".repeat(4096));
          const replies = [serverInfo, first, second, large];
          expect(replies.map((reply) => reply.binary)).toEqual(
            replies.map(() => shape.compression),
          );
          // Compressed frames never go through permessage-deflate as well.
          if (shape.compression) expect(replies.some((reply) => reply.rsv1)).toBe(false);
          if (shape.compression) {
            // The second delta compresses against the first.
            expect(second.wire).toBeLessThan(Buffer.byteLength(second.text) / 4);
          } else {
            // Older apps keep today's rule: text under 8 KiB goes out as it is.
            expect(second.rsv1).toBe(false);
            expect(second.wire).toBeGreaterThan(Buffer.byteLength(second.text));
            expect(large.rsv1).toBe(shape.deflate);
          }
          expect(large.wire < Buffer.byteLength(large.text) / 10).toBe(
            shape.deflate || shape.compression,
          );
        } finally {
          socket.terminate();
        }
      }
    } finally {
      await daemon.close();
    }
  },
  TEST_TIMEOUT_MS,
);

test(
  "an unadmitted socket holds no compressor and costs what it did before",
  async () => {
    const { connect } = await import("node:net");
    const daemon = await createTestHoorseDaemon();
    const compressText = spyOn(BunPhysicalSocket.prototype, "compressText");
    const sockets: import("node:net").Socket[] = [];
    // An upgrade that offers permessage-deflate, as browsers and OkHttp send it, then no hello.
    const open = () =>
      new Promise<string>((resolve, reject) => {
        const tcp = connect({ host: "127.0.0.1", port: daemon.port }, () =>
          tcp.write(
            [
              "GET /ws HTTP/1.1",
              `Host: 127.0.0.1:${daemon.port}`,
              "Upgrade: websocket",
              "Connection: Upgrade",
              "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
              "Sec-WebSocket-Version: 13",
              "Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits",
              "",
              "",
            ].join("\r\n"),
          ),
        );
        tcp.once("data", (data) => resolve(String(data)));
        tcp.once("error", reject);
        sockets.push(tcp);
      });
    try {
      const response = await open();
      expect(response).toContain(" 101 ");
      expect(response).toContain("server_no_context_takeover");
      Bun.gc(true);
      const before = process.memoryUsage().rss;
      for (let opened = 0; opened < 200; opened += 50)
        await Promise.all(Array.from({ length: 50 }, open));
      Bun.gc(true);
      const perSocket = (process.memoryUsage().rss - before) / 200;
      // About 9 KB, as before; a compressor per socket at upgrade cost about 218 KB.
      expect(perSocket).toBeLessThan(64 * 1024);
      expect(compressText).not.toHaveBeenCalled();
    } finally {
      for (const socket of sockets) socket.destroy();
      compressText.mockRestore();
      await daemon.close();
    }
  },
  TEST_TIMEOUT_MS,
);
test(
  "a resumed socket gets compressed text from a window of its own",
  async () => {
    const { default: NodeWebSocket } = await import("ws");
    const { logger, lines } = captureSessionLogs();
    const daemon = await createTestHoorseDaemon({ logger });
    const clientId = "compression-resume";
    const ping = (socket: InstanceType<typeof NodeWebSocket>) =>
      socket.send(
        JSON.stringify({
          type: "session",
          message: { type: "ping", requestId: `delta-${"streamed text ".repeat(100)}` },
        }),
      );
    const connect = async () => {
      const socket = new NodeWebSocket(`ws://127.0.0.1:${daemon.port}/ws`);
      // Each socket's reader starts empty, as the app's does.
      const readFrame = textFrameReader();
      const frames: { binary: boolean; text: string }[] = [];
      socket.on("message", (data: Buffer, isBinary: boolean) => {
        let text = data.toString();
        if (isBinary) {
          try {
            text = readFrame(new Uint8Array(data));
          } catch (error) {
            text = String(error);
          }
        }
        frames.push({ binary: isBinary, text });
      });
      await new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });
      socket.send(
        JSON.stringify({
          type: "hello",
          clientId,
          clientType: "mobile",
          protocolVersion: 2,
          compression: ["deflate"],
        }),
      );
      await waitFor(() => expect(frames.length).toBeGreaterThan(0), { timeout: 5_000 });
      ping(socket);
      const pong = (frame: { text: string }) => frame.text.includes('"type":"pong"');
      await waitFor(() => expect(frames.some(pong)).toBe(true), { timeout: 5_000 });
      return { socket, frames };
    };
    let second: Awaited<ReturnType<typeof connect>> | undefined;
    try {
      const first = await connect();
      await dropSocket(first, lines, clientId);
      // The new socket's frames would refer back into the old one's if the daemon kept its window.
      second = await connect();
      expect(
        linesFor(lines, "Client connected via hello", clientId).map((line) => line.resumed),
      ).toEqual([false, true]);
      for (const { frames } of [first, second]) {
        expect(frames.every((frame) => frame.binary)).toBe(true);
        // Every frame inflated; one the reader could not read would hold its error instead.
        expect(
          frames.map(
            (frame) => !(WSOutboundMessageSchema(JSON.parse(frame.text)) instanceof type.errors),
          ),
        ).not.toContain(false);
        expect(JSON.parse(frames[0]!.text).message.payload.status).toBe("server_info");
      }
    } finally {
      second?.socket.terminate();
      await daemon.close();
    }
  },
  TEST_TIMEOUT_MS,
);
test(
  "inbound text frames skip the Buffer round trip",
  async () => {
    const daemon = await createTestHoorseDaemon();
    const socket = await connectSocket(daemon.port, "text-frame-client");
    try {
      const message = { type: "session", message: { type: "ping", requestId: "plain-text" } };
      const text = JSON.stringify(message);
      const from = spyOn(Buffer, "from");
      let copies = 0;
      try {
        for (let n = 0; n < 10; n++) {
          await sendAndWait(
            socket,
            message,
            (response) =>
              response.type === "session" &&
              response.message.type === "pong" &&
              response.message.payload.requestId === "plain-text",
          );
        }
        copies = from.mock.calls.filter(([value]) => value === text).length;
      } finally {
        from.mockRestore();
      }
      expect(copies).toBe(0);
    } finally {
      socket.terminate();
      await daemon.close();
    }
  },
  TEST_TIMEOUT_MS,
);

interface SessionSocket {
  socket: BunWebSocket;
  /** The permissions the daemon granted in this socket's `server_info`. */
  grantedPermissions: readonly string[];
}

async function openSession(
  port: number,
  clientId: string,
  sessionPermissions?: readonly string[],
): Promise<SessionSocket> {
  const socket = new BunWebSocket(`ws://127.0.0.1:${port}/ws`, { perMessageDeflate: false });
  await waitForOpen(socket);
  const serverInfo = await sendAndWait(
    socket,
    {
      type: "hello",
      clientId,
      clientType: "browser",
      protocolVersion: 2,
      ...(sessionPermissions ? { sessionPermissions } : {}),
    },
    (message) =>
      message.type === "session" &&
      message.message.type === "status" &&
      message.message.payload.status === "server_info",
  );
  const payload = serverInfo.type === "session" && serverInfo.message.payload;
  const grantedPermissions =
    payload && "permissions" in payload && Array.isArray(payload.permissions)
      ? payload.permissions
      : [];
  return { socket, grantedPermissions };
}

interface SessionLogLine {
  msg: string;
  clientId?: string;
  sessionId?: string;
  resumed?: boolean;
  reconnectGraceMs?: number;
  code?: number;
  lastInboundAgeMs?: number | null;
  socketAgeMs?: number | null;
}

/** The daemon's session lifecycle log lines, which are the only place a session's identity shows. */
function captureSessionLogs(): { logger: Logger; lines: SessionLogLine[] } {
  const lines: SessionLogLine[] = [];
  const logger = createLogger(
    { level: "trace" },
    {
      write(chunk) {
        const line: SessionLogLine = JSON.parse(chunk);
        if (
          line.msg === "Client connected via hello" ||
          line.msg === "Client disconnected; waiting for reconnect" ||
          line.msg === "Client disconnected (grace timeout)"
        ) {
          lines.push(line);
        }
      },
    },
  );
  return { logger, lines };
}

function linesFor(lines: SessionLogLine[], msg: string, clientId: string): SessionLogLine[] {
  return lines.filter((line) => line.msg === msg && line.clientId === clientId);
}

/**
 * Drops the socket and waits until the daemon has seen it go and started the reconnect grace.
 * A reconnect that races the daemon noticing the drop would resume through the old socket instead.
 */
async function dropSocket(
  session: { socket: { terminate(): void } },
  lines: SessionLogLine[],
  clientId: string,
): Promise<void> {
  const noticed = linesFor(lines, "Client disconnected; waiting for reconnect", clientId).length;
  session.socket.terminate();
  await waitFor(
    () =>
      expect(linesFor(lines, "Client disconnected; waiting for reconnect", clientId)).toHaveLength(
        noticed + 1,
      ),
    { timeout: 10_000 },
  );
}

test.each(["recent ping", "recent session request", "silent since connect"] as const)(
  "an abrupt disconnect records inbound and socket age: %o",
  async (activity) => {
    let now = Date.now();
    const clock = spyOn(Date, "now").mockImplementation(() => now);
    const { logger, lines } = captureSessionLogs();
    let daemon: TestHoorseDaemon | undefined;
    let socket: BunWebSocket | undefined;
    const clientId = `abrupt-disconnect-${activity}`;
    try {
      daemon = await createTestHoorseDaemon({
        logger,
        opencode: { service: { mode: "external" } },
      });
      socket = await connectSocket(daemon.port, clientId);
      now += 12_000;
      if (activity === "recent ping") {
        await sendAndWait(socket, { type: "ping" }, (message) => message.type === "pong");
      }
      if (activity === "recent session request") {
        const requestId = "last-inbound-session-request";
        await sendAndWait(
          socket,
          { type: "session", message: { type: "ping", requestId, clientSentAt: now } },
          (message) =>
            message.type === "session" &&
            message.message.type === "pong" &&
            message.message.payload.requestId === requestId,
        );
      }
      now += 25;
      await dropSocket({ socket }, lines, clientId);
      const lastInboundAgeMs = activity === "silent since connect" ? 12_025 : 25;
      expect(linesFor(lines, "Client disconnected; waiting for reconnect", clientId)).toMatchObject(
        [
          {
            code: 1006,
            lastInboundAgeMs,
            socketAgeMs: 12_025,
          },
        ],
      );
    } finally {
      socket?.terminate();
      await daemon?.close();
      clock.mockRestore();
    }
  },
);

/** Every client whose session the daemon cleaned up after the grace, in order. */
function expiredClients(lines: SessionLogLine[]): (string | undefined)[] {
  return lines
    .filter((line) => line.msg === "Client disconnected (grace timeout)")
    .map((line) => line.clientId);
}

test(
  "a dropped session waits 90 seconds for its client by default",
  async () => {
    const { logger, lines } = captureSessionLogs();
    const daemon = await createTestHoorseDaemon({ logger });
    try {
      const session = await openSession(daemon.port, "default-grace-client");
      await dropSocket(session, lines, "default-grace-client");
      expect(
        linesFor(lines, "Client disconnected; waiting for reconnect", "default-grace-client")[0]
          ?.reconnectGraceMs,
      ).toBe(90_000);
    } finally {
      await daemon.close();
    }
  },
  TEST_TIMEOUT_MS,
);

test(
  "a reconnect within the grace resumes the same session and applies the new grants",
  async () => {
    const { logger, lines } = captureSessionLogs();
    const daemon = await createTestHoorseDaemon({ logger, sessionReconnectGraceMs: 2_000 });
    const sockets: BunWebSocket[] = [];
    try {
      const first = await openSession(daemon.port, "resuming-client", [
        "daemon.read",
        "files.read",
        "files.write",
      ]);
      const control = await openSession(daemon.port, "control-client");
      sockets.push(first.socket, control.socket);
      expect(new Set(first.grantedPermissions)).toEqual(
        new Set(["daemon.read", "files.read", "files.write"]),
      );

      await dropSocket(first, lines, "resuming-client");
      const resumed = await openSession(daemon.port, "resuming-client", [
        "daemon.read",
        "files.read",
      ]);
      sockets.push(resumed.socket);
      expect(new Set(resumed.grantedPermissions)).toEqual(new Set(["daemon.read", "files.read"]));

      const connected = linesFor(lines, "Client connected via hello", "resuming-client");
      expect(connected.map((line) => line.resumed)).toEqual([false, true]);
      expect(connected[1]?.sessionId).toBe(connected[0]?.sessionId);

      // The control client dropped after the resuming one, so its grace expiring means the
      // resuming client's old timer, had it survived the resume, has already cleaned its session.
      await dropSocket(control, lines, "control-client");
      await waitFor(() => expect(expiredClients(lines)).toEqual(["control-client"]), {
        timeout: 10_000,
      });
    } finally {
      for (const socket of sockets) socket.terminate();
      await daemon.close();
    }
  },
  TEST_TIMEOUT_MS,
);

test(
  "a reconnect after the grace cleans up the old session and starts a fresh one",
  async () => {
    const { logger, lines } = captureSessionLogs();
    const daemon = await createTestHoorseDaemon({ logger, sessionReconnectGraceMs: 100 });
    const sockets: BunWebSocket[] = [];
    try {
      const first = await openSession(daemon.port, "returning-client", ["daemon.read"]);
      sockets.push(first.socket);
      await dropSocket(first, lines, "returning-client");
      await waitFor(() => expect(expiredClients(lines)).toEqual(["returning-client"]), {
        timeout: 10_000,
      });

      const returned = await openSession(daemon.port, "returning-client");
      sockets.push(returned.socket);

      const connected = linesFor(lines, "Client connected via hello", "returning-client");
      expect(connected.map((line) => line.resumed)).toEqual([false, false]);
      expect(connected[1]?.sessionId).not.toBe(connected[0]?.sessionId);
      expect(returned.grantedPermissions).toEqual(OWNER_PERMISSIONS);
    } finally {
      for (const socket of sockets) socket.terminate();
      await daemon.close();
    }
  },
  TEST_TIMEOUT_MS,
);

test("a client that stops pinging, as a suspended phone does, is closed at its lease without a problem", async () => {
  const lines: { level: number; msg: string }[] = [];
  const logger = createLogger(
    { level: "info" },
    { write: (chunk: string) => void lines.push(JSON.parse(chunk)) },
  );
  // The lease runs on Date.now (read when the daemon is built): the test moves it past the lease
  // instead of waiting 45 s; the daemon's ten-second check then reaps the socket.
  let now = Date.now();
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const daemon = await createTestHoorseDaemon({ logger });
  try {
    const socket = await connectSocket(daemon.port, "suspended-phone");
    // Android froze the app: no pings and no close, so the socket stays open until the lease ends.
    const closed = new Promise<number>((resolve) =>
      socket.addEventListener("close", (event) => resolve(event.code)),
    );
    now += APPLICATION_SOCKET_LEASE_MS + 1_000;
    expect(await closed).toBe(1006);
    expect(
      lines
        .filter((line) => line.msg === "Closing physical WebSocket with expired application lease")
        .map((line) => line.level),
    ).toEqual([30]);
  } finally {
    clock.mockRestore();
    await daemon.close();
  }
}, 30_000);
