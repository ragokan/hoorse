import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createLogger, type Logger } from "./logger.js";
import { describe, expect, test } from "bun:test";

import { waitFor } from "../../../../test-utils/bun.js";
import { createTestHoorseDaemon } from "./test-utils/hoorse-daemon.js";
import { BunWebSocket } from "./test-utils/bun-websocket.js";
import { DaemonAuthenticationError, DaemonClient } from "@hoorse/client/internal/daemon-client";
import { encodeFileTransferFrame, FileTransferOpcode } from "@hoorse/protocol/binary-frames/index";
import { MAX_WEBSOCKET_MESSAGE_BYTES } from "@hoorse/protocol/websocket-message-limit";
import { readLocalCredentialForTarget } from "./local-credential.js";

const CORRECT_PASSWORD_HASH = "$2b$12$OLxyuuP9uLK30Uzc4wQX0O6liuU/Q1t5P2b0Ebf36mULvpVK3DRZW";

function connectWebSocket(params: {
  port: number;
  protocol?: string;
}): Promise<{ ws: BunWebSocket; protocol: string }> {
  return new Promise((resolve, reject) => {
    const ws = new BunWebSocket(
      `ws://127.0.0.1:${params.port}/ws`,
      params.protocol ? [params.protocol] : undefined,
    );
    ws.binaryType = "arraybuffer";
    ws.addEventListener("open", () => resolve({ ws, protocol: ws.protocol }), { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
}

describe("daemon bearer auth", () => {
  test("leaves HTTP and WebSocket open when no password is configured", async () => {
    const daemonHandle = await createTestHoorseDaemon();
    try {
      const response = await fetch(`http://127.0.0.1:${daemonHandle.port}/api/status`);
      expect(response.status).toBe(200);

      const { ws, protocol } = await connectWebSocket({ port: daemonHandle.port });
      expect(protocol).toBe("");
      ws.close();
    } finally {
      await daemonHandle.close();
    }
  });

  test("echoes the bearer subprotocol in the upgrade", async () => {
    const daemon = await createTestHoorseDaemon();
    try {
      const { ws, protocol } = await connectWebSocket({
        port: daemon.port,
        protocol: "hoorse.bearer.test-token",
      });
      expect(protocol).toBe("hoorse.bearer.test-token");
      ws.close();
    } finally {
      await daemon.close();
    }
  });

  test("closes an oversized inbound WebSocket message with 1009", async () => {
    const daemon = await createTestHoorseDaemon();
    let socket: BunWebSocket | undefined;
    try {
      socket = (await connectWebSocket({ port: daemon.port })).ws;
      const closed = new Promise<number>((resolve) =>
        socket!.addEventListener("close", ({ code }) => resolve(code), { once: true }),
      );
      socket.send(new Uint8Array(MAX_WEBSOCKET_MESSAGE_BYTES + 1));
      expect(await closed).toBe(1009);
    } finally {
      socket?.terminate();
      await daemon.close();
    }
  }, 20_000);

  test("requires Authorization bearer on protected HTTP routes when password is configured", async () => {
    const daemonHandle = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
    });
    try {
      const missing = await fetch(`http://127.0.0.1:${daemonHandle.port}/api/status`);
      expect(missing.status).toBe(401);

      const wrong = await fetch(`http://127.0.0.1:${daemonHandle.port}/api/status`, {
        headers: { Authorization: "Bearer wrong-password" },
      });
      expect(wrong.status).toBe(401);

      const correct = await fetch(`http://127.0.0.1:${daemonHandle.port}/api/status`, {
        headers: { Authorization: "Bearer correct-password" },
      });
      expect(correct.status).toBe(200);

      const localToken = (
        await readFile(join(daemonHandle.hoorseHome, "local-credential"), "utf8")
      ).trim();
      const local = await fetch(`http://127.0.0.1:${daemonHandle.port}/api/status`, {
        headers: { Authorization: `Bearer ${localToken}` },
      });
      expect(local.status).toBe(200);
    } finally {
      await daemonHandle.close();
    }
  });

  test("logs a request without credentials below warn and a request with a wrong password at warn", async () => {
    const lines: Array<{ level: number; msg: string; hasCredentials?: boolean }> = [];
    const logger = createLogger(
      { level: "info" },
      { write: (chunk: string) => lines.push(JSON.parse(chunk)) },
    );
    const daemonHandle = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
      logger,
    });
    try {
      const url = `http://127.0.0.1:${daemonHandle.port}/api/status`;
      expect((await fetch(url)).status).toBe(401);
      expect(
        (await fetch(url, { headers: { Authorization: "Bearer wrong-password" } })).status,
      ).toBe(401);
      expect((await fetch(url, { headers: { Authorization: "Basic dXNlcjpwYXNz" } })).status).toBe(
        401,
      );

      const rejections = lines.filter(({ msg }) => msg.startsWith("Rejected HTTP request"));
      expect(rejections.map(({ level, hasCredentials }) => ({ level, hasCredentials }))).toEqual([
        { level: 30, hasCredentials: false },
        { level: 40, hasCredentials: true },
        { level: 40, hasCredentials: true },
      ]);
    } finally {
      await daemonHandle.close();
    }
  });

  test("allows file downloads with only a capability token when password is configured", async () => {
    const daemonHandle = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
    });
    try {
      // No bearer at all: the route is reachable, but the download token store
      // rejects the request because no token was supplied (400, not 401).
      const missingToken = await fetch(`http://127.0.0.1:${daemonHandle.port}/api/files/download`);
      expect(missingToken.status).toBe(400);

      // An invalid token is rejected by the token store (403, not 401) — proving
      // the token, not the daemon password, is what guards this route.
      const invalidToken = await fetch(
        `http://127.0.0.1:${daemonHandle.port}/api/files/download?token=invalid-token`,
      );
      expect(invalidToken.status).toBe(403);
    } finally {
      await daemonHandle.close();
    }
  });

  test("bypasses bearer auth for preflight and liveness endpoints", async () => {
    const daemonHandle = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
    });
    try {
      const preflight = await fetch(`http://127.0.0.1:${daemonHandle.port}/api/status`, {
        method: "OPTIONS",
        headers: { Origin: "https://app.example.com" },
      });
      expect(preflight.status).toBe(204);

      const health = await fetch(`http://127.0.0.1:${daemonHandle.port}/api/health`);
      expect(health.status).toBe(200);

      const status = await fetch(`http://127.0.0.1:${daemonHandle.port}/api/status`);
      expect(status.status).toBe(401);
    } finally {
      await daemonHandle.close();
    }
  });

  test("accepts hello password and local credential", async () => {
    const daemonHandle = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
    });
    try {
      const token = (
        await readFile(join(daemonHandle.hoorseHome, "local-credential"), "utf8")
      ).trim();

      expect((await stat(join(daemonHandle.hoorseHome, "local-credential"))).mode & 0o777).toBe(
        0o600,
      );

      for (const auth of [
        { kind: "password", password: "correct-password" },
        { kind: "localCredential", token },
      ]) {
        const { ws } = await connectWebSocket({ port: daemonHandle.port });
        const serverInfo = new Promise<{ message?: { payload?: { permissions?: unknown } } }>(
          (resolve, reject) => {
            ws.addEventListener("message", ({ data }) => resolve(JSON.parse(data.toString())), {
              once: true,
            });
            ws.addEventListener("close", () => reject(new Error("closed before server_info")), {
              once: true,
            });
          },
        );
        ws.send(
          JSON.stringify({
            type: "hello",
            clientId: `test-${auth.kind}`,
            clientType: "cli",
            protocolVersion: 2,
            auth,
          }),
        );
        const frame = await serverInfo;
        const permissions = frame.message?.payload?.permissions;
        if (!Array.isArray(permissions)) throw new Error("Expected permissions in server_info");
        expect(permissions.includes("daemon.read")).toBe(true);
        expect(permissions.includes("session.write")).toBe(true);
        // Bun's asymmetric object matchers can mutate nested values in the received frame.
        expect(
          permissions.filter((grant) => grant === "tunnel.manage" || grant === "access.manage"),
        ).toEqual([]);
        expect(frame).toMatchObject({
          type: "session",
          message: {
            payload: { status: "server_info" },
          },
        });
        ws.close();
      }
    } finally {
      await daemonHandle.close();
    }
    await expect(
      readFile(join(daemonHandle.hoorseHome, "local-credential"), "utf8"),
    ).rejects.toThrow();
  });

  test("uses the per-run credential in memory after the file changes", async () => {
    const daemonHandle = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
    });
    try {
      const path = join(daemonHandle.hoorseHome, "local-credential");
      const token = (await readFile(path, "utf8")).trim();
      await writeFile(path, "stale-on-disk\n");
      const { ws } = await connectWebSocket({ port: daemonHandle.port });
      const serverInfo = new Promise<unknown>((resolve) => {
        ws.addEventListener("message", ({ data }) => resolve(JSON.parse(data.toString())), {
          once: true,
        });
      });
      ws.send(
        JSON.stringify({
          type: "hello",
          clientId: "local-after-file-change",
          clientType: "cli",
          protocolVersion: 2,
          auth: { kind: "localCredential", token },
        }),
      );
      await expect(serverInfo).resolves.toMatchObject({
        type: "session",
        message: { payload: { status: "server_info" } },
      });
      ws.close();
    } finally {
      await daemonHandle.close();
    }
  });

  test("a desktop-style client connects to its password-protected local daemon without a saved password", async () => {
    const daemonHandle = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
    });
    const target = `127.0.0.1:${daemonHandle.port}`;
    await writeFile(
      join(daemonHandle.hoorseHome, "hoorse.pid"),
      JSON.stringify({ listen: target }),
    );
    const client = new DaemonClient({
      url: `ws://${target}/ws`,
      clientId: "local-credential-test",
      clientType: "browser",
      localCredential: async () =>
        readLocalCredentialForTarget(daemonHandle.hoorseHome, target) ?? undefined,
      webSocketFactory: (url, options) =>
        new BunWebSocket(url, {
          protocols: options?.protocols,
          headers: options?.headers,
        }),
      reconnect: { enabled: false },
    });
    try {
      await client.connect();
      expect(client.getLastServerInfoMessage()?.serverId).toBe(daemonHandle.daemon.getServerId());
    } finally {
      await client.close();
      await daemonHandle.close();
    }
  });

  test("rejects a wrong hello password with a protocol frame before close", async () => {
    const daemonHandle = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
    });
    try {
      const socket = await openRawSocket(daemonHandle.port);
      socket.ws.send(hello({ clientId: "wrong", auth: { kind: "password", password: "wrong" } }));
      expect(await socket.closed).toEqual({ code: 4401, reason: "Incorrect password" });
      expect(socket.frames).toEqual([
        { type: "hello.rejected", reason: "incorrect_password", accepts: ["password"] },
      ]);
    } finally {
      await daemonHandle.close();
    }
  });

  test("surfaces a typed auth reason from a real client with the wrong password", async () => {
    const daemonHandle = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
    });
    const client = new DaemonClient({
      url: `ws://127.0.0.1:${daemonHandle.port}/ws`,
      clientId: "typed-wrong-password",
      clientType: "browser",
      password: "wrong password",
      webSocketFactory: (url, options) =>
        new BunWebSocket(url, {
          protocols: options?.protocols,
          headers: options?.headers,
        }),
      reconnect: { enabled: false },
    });
    try {
      await expect(client.connect()).rejects.toMatchObject({
        name: "DaemonAuthenticationError",
        reason: "incorrect_password",
      } satisfies Partial<DaemonAuthenticationError>);
    } finally {
      await client.close();
      await daemonHandle.close();
    }
  });

  test("authenticates a real browser client when its password is invalid as a WebSocket subprotocol", async () => {
    const password = "two words";
    const daemonHandle = await createTestHoorseDaemon({
      auth: { password: await Bun.password.hash(password, { algorithm: "bcrypt", cost: 4 }) },
    });
    const client = new DaemonClient({
      url: `ws://127.0.0.1:${daemonHandle.port}/ws`,
      clientId: "browser-password-with-spaces",
      clientType: "browser",
      password,
      webSocketFactory: (url, options) =>
        new BunWebSocket(url, {
          protocols: options?.protocols,
          headers: options?.headers,
        }),
      reconnect: { enabled: false },
    });
    try {
      await client.connect();
      expect(client.getLastServerInfoMessage()?.serverId).toBeTruthy();
    } finally {
      await client.close();
      await daemonHandle.close();
    }
  });

  test("ignores a proxy Basic header and admits the hello password", async () => {
    const daemonHandle = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
    });
    try {
      const ws = new BunWebSocket(`ws://127.0.0.1:${daemonHandle.port}/ws`, {
        headers: { Authorization: "Basic proxy-credential" },
      });
      ws.binaryType = "arraybuffer";
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve(), { once: true });
        ws.addEventListener("error", reject, { once: true });
      });
      const info = new Promise<unknown>((resolve) => {
        ws.addEventListener("message", ({ data }) => resolve(JSON.parse(String(data))), {
          once: true,
        });
      });
      ws.send(
        JSON.stringify({
          type: "hello",
          clientId: "behind-basic-proxy",
          clientType: "cli",
          protocolVersion: 2,
          auth: { kind: "password", password: "correct-password" },
        }),
      );
      await expect(info).resolves.toMatchObject({
        type: "session",
        message: { payload: { status: "server_info" } },
      });
      ws.close();
    } finally {
      await daemonHandle.close();
    }
  });

  test("sends password_required to a capable client without a credential", async () => {
    const daemonHandle = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
    });
    try {
      const socket = await openRawSocket(daemonHandle.port);
      socket.ws.send(hello({ clientId: "capable" }));
      expect((await socket.closed).code).toBe(4401);
      expect(socket.frames).toEqual([
        { type: "hello.rejected", reason: "password_required", accepts: ["password"] },
      ]);
    } finally {
      await daemonHandle.close();
    }
  });

  test("closes a pre-hello ping without sending server data", async () => {
    const daemonHandle = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
    });
    try {
      const socket = await openRawSocket(daemonHandle.port);
      socket.ws.send(JSON.stringify({ type: "ping" }));
      expect((await socket.closed).code).toBe(4002);
      expect(socket.frames).toEqual([]);
    } finally {
      await daemonHandle.close();
    }
  });
});

interface RawSocket {
  ws: BunWebSocket;
  /** Every frame the daemon sent, in order. */
  frames: unknown[];
  closed: Promise<{ code: number; reason: string }>;
}

async function openRawSocket(port: number): Promise<RawSocket> {
  const { ws } = await connectWebSocket({ port });
  const frames: unknown[] = [];
  ws.addEventListener("message", ({ data }) => frames.push(JSON.parse(String(data))));
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.addEventListener("close", ({ code, reason }) => resolve({ code, reason }), { once: true }),
  );
  return { ws, frames, closed };
}

function hello(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "hello",
    clientId: "raw-client",
    clientType: "cli",
    protocolVersion: 2,
    ...overrides,
  });
}

function isServerInfo(frame: unknown): boolean {
  const message = (frame as { message?: { payload?: { status?: string } } }).message;
  return message?.payload?.status === "server_info";
}

/** Resolves with the close, or fails fast when the daemon leaves a misbehaving socket open. */
async function closeWithin(
  socket: RawSocket,
  ms = 3_000,
): Promise<{ code: number; reason: string }> {
  const stillOpen = Symbol("still open");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    socket.closed,
    new Promise<typeof stillOpen>((resolve) => {
      timer = setTimeout(() => resolve(stillOpen), ms);
    }),
  ]);
  clearTimeout(timer);
  if (outcome === stillOpen) {
    throw new Error(
      `daemon kept the socket open for ${ms}ms; frames received: ${JSON.stringify(socket.frames)}`,
    );
  }
  return outcome;
}

describe("hello admission rejections on a real daemon", () => {
  test.each([
    [
      "a binary frame",
      encodeFileTransferFrame({
        opcode: FileTransferOpcode.FileChunk,
        requestId: "before-admission",
        payload: new Uint8Array([0, 255, 99]),
      }),
    ],
    [
      "a session message",
      JSON.stringify({
        type: "session",
        message: { type: "ping", requestId: "before-hello", clientSentAt: 1 },
      }),
    ],
  ])("closes %s sent before hello without session data", async (_label, frame) => {
    const daemon = await createTestHoorseDaemon();
    try {
      const socket = await openRawSocket(daemon.port);
      socket.ws.send(frame);
      expect(await closeWithin(socket)).toEqual({
        code: 4002,
        reason: "Session message before hello",
      });
      expect(socket.frames).toEqual([]);
    } finally {
      await daemon.close();
    }
  });

  test("closes a second hello sent while the first is still checking its password", async () => {
    // bcrypt cost 12 keeps the first hello in its password check while the second one arrives.
    const daemon = await createTestHoorseDaemon({ auth: { password: CORRECT_PASSWORD_HASH } });
    try {
      const socket = await openRawSocket(daemon.port);
      const auth = { kind: "password", password: "correct-password" };
      socket.ws.send(hello({ clientId: "double-hello", auth }));
      socket.ws.send(hello({ clientId: "double-hello", auth }));
      expect(await closeWithin(socket)).toEqual({
        code: 4002,
        reason: "Session message before hello",
      });
      expect(socket.frames).toEqual([]);
    } finally {
      await daemon.close();
    }
  });

  test("closes a hello on an admitted socket and sends nothing after the server info", async () => {
    const daemon = await createTestHoorseDaemon();
    try {
      const socket = await openRawSocket(daemon.port);
      socket.ws.send(hello({ clientId: "hello-twice" }));
      await waitFor(() => expect(socket.frames.some(isServerInfo)).toBe(true));
      const framesWhenAdmitted = socket.frames.length;

      socket.ws.send(hello({ clientId: "hello-twice" }));
      expect(await closeWithin(socket)).toEqual({ code: 4002, reason: "Unexpected hello" });
      expect(socket.frames).toHaveLength(framesWhenAdmitted);
    } finally {
      await daemon.close();
    }
  });

  test("rejects protocol version 0 as incompatible even with a valid password", async () => {
    const daemon = await createTestHoorseDaemon({ auth: { password: CORRECT_PASSWORD_HASH } });
    try {
      const socket = await openRawSocket(daemon.port);
      socket.ws.send(
        hello({
          protocolVersion: 0,
          auth: { kind: "password", password: "correct-password" },
        }),
      );
      expect(await closeWithin(socket)).toEqual({
        code: 4003,
        reason: "Incompatible protocol version",
      });
      expect(socket.frames).toEqual([
        { type: "hello.rejected", reason: "incompatible_protocol", accepts: ["password"] },
      ]);
    } finally {
      await daemon.close();
    }
  });
});

interface LogLine {
  level: number;
  msg: string;
  [field: string]: unknown;
}

function captureLogLines(): { logger: Logger; lines: LogLine[]; longestLine: () => number } {
  const lines: LogLine[] = [];
  let longest = 0;
  const logger = createLogger(
    { level: "info" },
    {
      write: (chunk: string) => {
        longest = Math.max(longest, chunk.length);
        lines.push(JSON.parse(chunk) as LogLine);
      },
    },
  );
  return { logger, lines, longestLine: () => longest };
}

describe("hello timeout", () => {
  test("closes a socket that never says hello with 4001 and no session, logged at info", async () => {
    // A client that opens a socket and goes quiet is a phone whose path died mid-connect or a
    // probe the app abandoned: the app already gave up on it, and nothing on this side is wrong.
    const { logger, lines } = captureLogLines();
    const daemon = await createTestHoorseDaemon({ logger, helloTimeoutMs: 200 });
    try {
      const socket = await openRawSocket(daemon.port);

      expect(await closeWithin(socket)).toEqual({ code: 4001, reason: "Hello timeout" });
      expect(socket.frames).toEqual([]);
      expect(
        lines
          .filter(
            ({ msg }) => msg.endsWith("missing hello") || msg === "Client connected via hello",
          )
          .map(({ level, msg }) => ({ level, msg })),
      ).toEqual([{ level: 30, msg: "Closing connection due to missing hello" }]);
    } finally {
      await daemon.close();
    }
  });

  test("leaves a socket that said hello and passed a slow password check open past the window", async () => {
    // bcrypt cost 12 takes about 200 ms; the window is ten times that.
    const daemon = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
      helloTimeoutMs: 2_000,
    });
    try {
      const admitted = await openRawSocket(daemon.port);
      let admittedClosed = false;
      void admitted.closed.then(() => (admittedClosed = true));
      admitted.ws.send(
        hello({
          clientId: "slow-password-check",
          auth: { kind: "password", password: "correct-password" },
        }),
      );
      const silent = await openRawSocket(daemon.port);

      // The silent socket attached after the admitted one, so its 4001 means the admitted
      // socket's window has already passed.
      expect(await closeWithin(silent)).toEqual({ code: 4001, reason: "Hello timeout" });
      expect(admittedClosed).toBe(false);
      // The window bounds the wait for hello, not bcrypt: on a loaded runner the check can still
      // be running here, so wait for the admission itself instead of the window's end.
      const outcome = await Promise.race([
        admitted.closed,
        waitFor(() => expect(admitted.frames.filter(isServerInfo)).toHaveLength(1), {
          timeout: 20_000,
        }).then(() => "admitted"),
      ]);
      expect(outcome).toBe("admitted");

      admitted.ws.send(JSON.stringify({ type: "ping" }));
      await waitFor(() => expect(admitted.frames).toContainEqual({ type: "pong" }));
      admitted.ws.close();
    } finally {
      await daemon.close();
    }
  });

  test("admits a correct password whose check runs past the hello window", async () => {
    // The check waits out its peer's backoff, which two failed guesses make two seconds, so it runs
    // past the window by a fixed margin however fast bcrypt is. The hello itself arrives well inside
    // the window.
    const daemon = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
      helloTimeoutMs: 800,
    });
    try {
      for (let guess = 0; guess < 2; guess++) {
        const wrong = await fetch(`http://127.0.0.1:${daemon.port}/api/status`, {
          headers: { Authorization: "Bearer wrong-password" },
        });
        expect(wrong.status).toBe(401);
      }
      const socket = await openRawSocket(daemon.port);
      socket.ws.send(
        hello({
          clientId: "password-check-past-window",
          auth: { kind: "password", password: "correct-password" },
        }),
      );
      const outcome = await Promise.race([
        socket.closed,
        waitFor(() => expect(socket.frames.filter(isServerInfo)).toHaveLength(1), {
          timeout: 20_000,
        }).then(() => "admitted"),
      ]);
      expect(outcome).toBe("admitted");
      socket.ws.send(JSON.stringify({ type: "ping" }));
      await waitFor(() => expect(socket.frames).toContainEqual({ type: "pong" }));
      socket.ws.close();
    } finally {
      await daemon.close();
    }
  }, 30_000);
});

describe("version skew in inbound messages", () => {
  test("a request this daemon does not know is info, a known request with a bad payload warns", async () => {
    const { logger, lines } = captureLogLines();
    const daemon = await createTestHoorseDaemon({ logger });
    try {
      const socket = await openRawSocket(daemon.port);
      socket.ws.send(hello({ clientId: "version-skew" }));
      await waitFor(() => expect(socket.frames.some(isServerInfo)).toBe(true));
      // A newer app asking an older daemon for a request added in the newer version.
      socket.ws.send(
        JSON.stringify({
          type: "session",
          message: { type: "sessions.not-yet-added.request", requestId: "unknown" },
        }),
      );
      socket.ws.send(
        JSON.stringify({
          type: "session",
          message: {
            type: "opencode.call.request",
            requestId: "known-bad",
            method: "GET",
            path: "/api/session",
            query: { limit: 10 },
          },
        }),
      );
      const validationFailures = () =>
        lines.filter(({ msg }) => msg === "WS inbound message validation failed");
      await waitFor(() => expect(validationFailures()).toHaveLength(2));
      expect(
        validationFailures().map(({ requestType, level }) => ({ requestType, level })),
      ).toEqual([
        { requestType: "sessions.not-yet-added.request", level: 30 },
        { requestType: "opencode.call.request", level: 40 },
      ]);
      socket.ws.close();
    } finally {
      await daemon.close();
    }
  });
});

describe("frames before admission", () => {
  test("closes a frame over 64 KiB sent before hello without parsing it", async () => {
    const { logger, lines } = captureLogLines();
    const daemon = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
      logger,
    });
    try {
      const socket = await openRawSocket(daemon.port);
      // A valid ping once parsed: only the size can reject it before JSON.parse runs.
      const frame = JSON.stringify({ type: "ping", pad: "0".repeat(64 * 1024) });
      socket.ws.send(frame);
      expect(await closeWithin(socket)).toEqual({ code: 1009, reason: "Message too big" });
      expect(socket.frames).toEqual([]);
      expect(
        lines
          .filter(({ msg }) => msg === "Rejected oversized message before hello")
          .map(({ level, bytes }) => ({ level, bytes })),
      ).toEqual([{ level: 40, bytes: frame.length }]);
    } finally {
      await daemon.close();
    }
  });

  test("logs an invalid hello's issue count and paths, not its issues", async () => {
    // Every bad item used to become a Zod issue, and the warn line carried all of them: 20,000
    // items made a 12 MB line before the password was ever looked at.
    const { logger, lines, longestLine } = captureLogLines();
    const daemon = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
      logger,
    });
    try {
      const socket = await openRawSocket(daemon.port);
      socket.ws.send(hello({ sessionPermissions: Array.from({ length: 20_000 }, () => 1) }));
      expect(await closeWithin(socket)).toEqual({ code: 4002, reason: "Invalid hello" });
      expect(
        lines
          .filter(({ msg }) => msg === "Rejected invalid hello")
          .map(({ level, issueCount, issuePaths }) => ({ level, issueCount, issuePaths })),
      ).toEqual([{ level: 40, issueCount: 1, issuePaths: ["sessionPermissions"] }]);
      expect(longestLine()).toBeLessThan(2_000);
    } finally {
      await daemon.close();
    }
  });

  test.each([
    ["a whitespace-only clientId", { clientId: "   " }],
    ["an empty clientId", { clientId: "" }],
    ["a clientId over 1,024 characters", { clientId: "c".repeat(1_025) }],
    ["an appVersion over 256 characters", { appVersion: "1".repeat(257) }],
    [
      "more than 64 session permissions",
      { sessionPermissions: Array.from({ length: 65 }, () => "daemon.read") },
    ],
    [
      "a password over 4,096 characters",
      { auth: { kind: "password", password: "p".repeat(4_097) } },
    ],
    [
      "a local credential over 1,024 characters",
      { auth: { kind: "localCredential", token: "t".repeat(1_025) } },
    ],
  ])("closes a hello with %s before admitting it", async (_label, overrides) => {
    const daemon = await createTestHoorseDaemon();
    try {
      const socket = await openRawSocket(daemon.port);
      socket.ws.send(hello(overrides));
      expect(await closeWithin(socket)).toEqual({ code: 4002, reason: "Invalid hello" });
      expect(socket.frames).toEqual([]);
    } finally {
      await daemon.close();
    }
  });

  test("logs an admitted client's invalid message by issue count and paths", async () => {
    const { logger, lines, longestLine } = captureLogLines();
    const daemon = await createTestHoorseDaemon({ logger });
    try {
      const socket = await openRawSocket(daemon.port);
      socket.ws.send(hello({ clientId: "invalid-session-message" }));
      await waitFor(() => expect(socket.frames.some(isServerInfo)).toBe(true));
      socket.ws.send(
        JSON.stringify({
          type: "session",
          message: {
            type: "opencode.call.request",
            requestId: "many-issues",
            method: "GET",
            path: "/api/session",
            query: Object.fromEntries(Array.from({ length: 5000 }, (_, index) => [`k${index}`, 1])),
          },
        }),
      );
      await waitFor(() =>
        expect(socket.frames).toContainEqual(
          expect.objectContaining({
            message: expect.objectContaining({ type: "rpc_error" }),
          }),
        ),
      );
      const failure = lines.find(({ msg }) => msg === "WS inbound message validation failed");
      expect({
        issueCount: failure?.issueCount,
        firstPath: (failure?.issuePaths as string[] | undefined)?.[0],
        pathCount: (failure?.issuePaths as string[] | undefined)?.length,
      }).toEqual({
        issueCount: 5_000,
        firstPath: "message.query.k0",
        pathCount: 5,
      });
      expect(longestLine()).toBeLessThan(2_000);
      const rpcError = socket.frames.find(
        (frame) => (frame as { message?: { type?: string } }).message?.type === "rpc_error",
      ) as { message: { payload: { error: string } } };
      expect(rpcError.message.payload.error.length).toBeLessThan(1_000);
      socket.ws.close();
    } finally {
      await daemon.close();
    }
  });
});

interface GuessClose {
  index: number;
  code: number;
  reason: string;
}

function sendWrongPasswordHello(input: { socket: RawSocket; index: number; closes: GuessClose[] }) {
  const { socket, index, closes } = input;
  void socket.closed.then(({ code, reason }) => closes.push({ index, code, reason }));
  socket.ws.send(
    hello({
      clientId: `guess-${index}`,
      auth: { kind: "password", password: `wrong-password-${index}` },
    }),
  );
}

function closesWithCode(closes: GuessClose[], code: number): GuessClose[] {
  return closes.filter((close) => close.code === code);
}

async function recordStatus(input: {
  url: string;
  bearer: string;
  signal: AbortSignal;
  statuses: number[];
}): Promise<void> {
  try {
    const response = await fetch(input.url, {
      headers: { Authorization: `Bearer ${input.bearer}` },
      signal: input.signal,
    });
    input.statuses.push(response.status);
  } catch (error) {
    if (!input.signal.aborted) throw error;
  }
}

function countStatus(statuses: number[], status: number): number {
  return statuses.filter((received) => received === status).length;
}

describe("password guessing limits", () => {
  test("turns away a peer's wrong hellos past its queue and still admits a known password at once", async () => {
    const { logger, lines } = captureLogLines();
    const daemon = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
      logger,
    });
    const sockets: RawSocket[] = [];
    try {
      const known = await openRawSocket(daemon.port);
      sockets.push(known);
      const correct = { kind: "password", password: "correct-password" };
      known.ws.send(hello({ clientId: "known-client", auth: correct }));
      await waitFor(() => expect(known.frames.some(isServerInfo)).toBe(true), { timeout: 10_000 });

      const flood = await Promise.all(Array.from({ length: 8 }, () => openRawSocket(daemon.port)));
      sockets.push(...flood);
      const closes: GuessClose[] = [];
      flood.forEach((socket, index) => sendWrongPasswordHello({ socket, index, closes }));

      // One check runs and three wait their turn behind it; the other four are refused unchecked.
      await waitFor(() => expect(closesWithCode(closes, 4401)).toHaveLength(1), {
        timeout: 10_000,
      });
      // Separate sockets reach the daemon in no fixed order, so which four are refused can vary.
      expect(closesWithCode(closes, 1013).map(({ code, reason }) => ({ code, reason }))).toEqual(
        Array.from({ length: 4 }, () => ({ code: 1013, reason: "Try again later" })),
      );

      // The known password skips the queue: it is admitted while the peer's next guess still waits
      // out its backoff.
      const again = await openRawSocket(daemon.port);
      sockets.push(again);
      let closesWhenAdmitted: number | null = null;
      again.ws.addEventListener("message", () => (closesWhenAdmitted ??= closes.length));
      again.ws.send(hello({ clientId: "known-client-again", auth: correct }));
      await waitFor(() => expect(again.frames.some(isServerInfo)).toBe(true), { timeout: 5_000 });
      expect<number | null>(closesWhenAdmitted).toBe(5);

      const firstRejection = lines.find(
        ({ msg }) => msg === "Rejected hello with an invalid daemon password",
      );
      expect(firstRejection).toMatchObject({
        level: 40,
        clientId: expect.stringMatching(/^guess-\d$/),
      });
      expect(
        lines.filter(({ msg }) => msg === "Refused hello while too many password checks wait"),
      ).toHaveLength(4);
      expect(lines.some((line) => JSON.stringify(line).includes("wrong-password-"))).toBe(false);
    } finally {
      for (const socket of sockets) socket.ws.close();
      await daemon.close();
    }
  }, 30_000);

  test("answers 429 on /api/status to a peer's wrong bearers past its queue", async () => {
    const { logger, lines } = captureLogLines();
    const daemon = await createTestHoorseDaemon({
      auth: { password: CORRECT_PASSWORD_HASH },
      logger,
    });
    const abort = new AbortController();
    try {
      const statuses: number[] = [];
      const requests = Array.from({ length: 8 }, (_, index) =>
        recordStatus({
          url: `http://127.0.0.1:${daemon.port}/api/status`,
          bearer: `wrong-password-${index}`,
          signal: abort.signal,
          statuses,
        }),
      );
      await waitFor(() => expect(countStatus(statuses, 401)).toBe(1), { timeout: 10_000 });
      expect(countStatus(statuses, 429)).toBe(4);
      expect(
        lines.filter(
          ({ msg }) => msg === "Refused HTTP request while too many password checks wait",
        ),
      ).toEqual(
        Array.from({ length: 4 }, () => expect.objectContaining({ level: 40, throttled: true })),
      );
      expect(JSON.stringify(lines)).not.toContain("wrong-password-");
      abort.abort();
      await Promise.all(requests);
    } finally {
      abort.abort();
      await daemon.close();
    }
  }, 30_000);
});
