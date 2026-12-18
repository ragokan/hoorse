import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLogger } from "../logger.js";
import {
  createEncryptedTransportFactory,
  decodeDaemonPublicKey,
  E2EE_CLOSE_CODE,
  E2EE_HANDSHAKE_FAILED,
  E2EE_WS_PATH,
  generateE2eeKeyPair,
} from "@hoorse/client/e2ee";
import { nobleE2eePrimitives } from "@hoorse/client/e2ee/noble";
import { DaemonClient, type TextFrameReader } from "@hoorse/client/internal/daemon-client";
import { TextFrameStreamReader } from "@hoorse/protocol/binary-frames/compressed-text-stream";
import { createWebSocketTransportFactory } from "@hoorse/client/internal/daemon-client-websocket-transport";
import type { DaemonTransportFactory } from "@hoorse/client/internal/daemon-client-transport-types";
import { hashDaemonPassword } from "../auth.js";
import { E2EE_KEY_FILENAME } from "../e2ee-key.js";
import { createTestHoorseDaemon, type TestHoorseDaemon } from "../test-utils/hoorse-daemon.js";
import { BunWebSocket } from "../test-utils/bun-websocket.js";
import { removeAfter } from "../../../../../test-utils/remove-after.js";
import { closing } from "../../../../../test-utils/closing.js";

const PASSWORD = "encrypted-route-test";
const BACKUP_HOST = "backup.example.test";

/** The node client path: Bun's WebSocket, with the Host a tunnel such as cloudflared forwards. */
function bunSocketFactory(host?: string): DaemonTransportFactory {
  return createWebSocketTransportFactory(
    (url, options) =>
      new BunWebSocket(url, {
        protocols: options?.protocols,
        headers: { ...options?.headers, ...(host ? { Host: host } : {}) },
      }),
  );
}

function encryptedClient(
  daemon: TestHoorseDaemon,
  options: { key: Uint8Array; host?: string; password?: string },
): DaemonClient {
  return new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}${E2EE_WS_PATH}`,
    clientId: crypto.randomUUID(),
    password: options.password ?? PASSWORD,
    reconnect: { enabled: false },
    transportFactory: createEncryptedTransportFactory(bunSocketFactory(options.host), options.key, {
      primitives: nobleE2eePrimitives,
    }),
  });
}

function plainClient(daemon: TestHoorseDaemon): DaemonClient {
  return new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    clientId: crypto.randomUUID(),
    password: PASSWORD,
    reconnect: { enabled: false },
  });
}

async function withClient<T>(client: DaemonClient, run: (client: DaemonClient) => Promise<T>) {
  try {
    await client.connect();
    return await run(client);
  } finally {
    await client.close();
  }
}

/** Resolves with the first close or error of a plain WebSocket, or "open". */
function firstSocketEvent(socket: WebSocket): Promise<string> {
  return new Promise((resolve) => {
    socket.addEventListener("open", () => resolve("open"), { once: true });
    socket.addEventListener("error", () => resolve("error"), { once: true });
    socket.addEventListener("close", (event) => resolve(`close ${event.code}`), { once: true });
  });
}

let daemon: TestHoorseDaemon;
let key: Uint8Array;
let folder: string;
const records: Array<Record<string, unknown>> = [];

beforeAll(async () => {
  daemon = await createTestHoorseDaemon({
    auth: { password: hashDaemonPassword(PASSWORD) },
    // Any Host, so the encrypted-only rule alone keeps the backup name off the plain routes.
    hostnames: true,
    encryptedHostnames: [BACKUP_HOST],
    logger: createLogger(
      { level: "info" },
      { write: (line: string) => void records.push(JSON.parse(line)) },
    ),
  });
  key = decodeDaemonPublicKey(
    JSON.parse(readFileSync(path.join(daemon.hoorseHome, E2EE_KEY_FILENAME), "utf8")).publicKey,
  );
  folder = mkdtempSync(path.join(tmpdir(), "hoorse-e2ee-files-"));
});

afterAll(async () => {
  await daemon?.close();
  if (folder) rmSync(folder, { recursive: true, force: true });
});

describe("encrypted route on a real daemon", () => {
  test("server_info carries the key file's public key on every route, and no features block", async () => {
    const plain = await withClient(plainClient(daemon), async (client) =>
      client.getLastServerInfoMessage(),
    );
    expect(plain?.e2eePublicKey).toBe(Buffer.from(key).toString("base64url"));
    expect(plain).not.toHaveProperty("features");
    const encrypted = await withClient(encryptedClient(daemon, { key }), async (client) =>
      client.getLastServerInfoMessage(),
    );
    expect(encrypted).toEqual(plain);
  });

  test("admits with the password over /ws/e2ee and carries text and binary frames like /ws", async () => {
    const bytes = new Uint8Array(8 * 1024 * 1024).map((_, i) => (i * 131 + 17) & 0xff);
    writeFileSync(path.join(folder, "large.bin"), bytes);
    const timings: Record<string, number> = {};
    for (const [label, client] of [
      ["plain", plainClient(daemon)],
      ["encrypted", encryptedClient(daemon, { key })],
    ] as const) {
      await withClient(client, async (connected) => {
        expect(connected.getConnectionState().status).toBe("connected");
        expect((await connected.getDaemonConfig()).config.hostnames).toBe(true);
        const started = performance.now();
        const file = await connected.readFile(folder, "large.bin");
        timings[label] = performance.now() - started;
        expect(file.size).toBe(bytes.byteLength);
        expect(Buffer.from(file.bytes).equals(Buffer.from(bytes))).toBe(true);
        const upload = await connected.uploadFile({
          fileName: `${label}.bin`,
          mimeType: "application/octet-stream",
          bytes: bytes.subarray(0, 3 * 1024 * 1024 + 5),
        });
        expect(upload.error).toBeNull();
        expect(upload.file?.size).toBe(3 * 1024 * 1024 + 5);
      });
    }
    console.info(
      `8 MiB file read: plain ${timings.plain!.toFixed(0)} ms, encrypted ${timings.encrypted!.toFixed(0)} ms`,
    );
    const encryptedConnect = records.find(
      (record) => record.msg === "Client connected via hello" && record.route === "e2ee",
    );
    expect(encryptedConnect).toBeDefined();
  }, 60_000);

  // Compressing before sealing would show the relay how compressible each record is
  // (docs/architecture.md#transport). The app asks on every route; the plain one shows it asked.
  test("an app that asks for compressed text gets it on /ws and plain text inside the channel", async () => {
    const compressedFrames: Record<string, number> = { plain: 0, encrypted: 0 };
    const reader = (label: string) => (): TextFrameReader => {
      const stream = new TextFrameStreamReader();
      return {
        read: (frame) => {
          compressedFrames[label]! += 1;
          return stream.read(frame);
        },
      };
    };
    for (const [label, route] of [
      ["plain", { url: `ws://127.0.0.1:${daemon.port}/ws` }],
      [
        "encrypted",
        {
          url: `ws://127.0.0.1:${daemon.port}${E2EE_WS_PATH}`,
          transportFactory: createEncryptedTransportFactory(bunSocketFactory(), key, {
            primitives: nobleE2eePrimitives,
          }),
        },
      ],
    ] as const) {
      const client = new DaemonClient({
        ...route,
        clientId: crypto.randomUUID(),
        password: PASSWORD,
        reconnect: { enabled: false },
        createTextFrameReader: reader(label),
      });
      await withClient(client, async (connected) => {
        expect(connected.getConnectionState().status).toBe("connected");
        expect((await connected.getDaemonConfig()).config.hostnames).toBe(true);
      });
    }
    expect(compressedFrames.plain).toBeGreaterThan(0);
    expect(compressedFrames.encrypted).toBe(0);
  });

  test("the password is still checked inside the channel", async () => {
    await using client = closing(encryptedClient(daemon, { key, password: "wrong" }));
    await expect(client.connect()).rejects.toThrow("Incorrect password");
  });

  test("a client pinned to another key fails the handshake before any frame or hello, and the daemon logs one line", async () => {
    const events: string[] = [];
    const rejections = () =>
      records.filter((record) =>
        String(record.msg).startsWith("Rejected an encrypted connection whose handshake"),
      ).length;
    const before = rejections();
    const transport = createEncryptedTransportFactory(
      bunSocketFactory(),
      generateE2eeKeyPair(nobleE2eePrimitives).publicKey,
      { primitives: nobleE2eePrimitives },
    )({ url: `ws://127.0.0.1:${daemon.port}${E2EE_WS_PATH}` });
    const closed = new Promise<unknown>((resolve) => transport.onClose(resolve));
    transport.onOpen(() => events.push("open"));
    transport.onMessage(() => {
      events.push("message");
    });
    expect(await closed).toEqual({ code: E2EE_CLOSE_CODE, reason: E2EE_HANDSHAKE_FAILED });
    expect(events).toEqual([]);
    expect(rejections() - before).toBe(1);
  });

  test("a plaintext hello on /ws/e2ee never reaches admission", async () => {
    const socket = new BunWebSocket(`ws://127.0.0.1:${daemon.port}${E2EE_WS_PATH}`);
    await firstSocketEvent(socket);
    const closed = new Promise<{ code: number; reason: string }>((resolve) =>
      socket.addEventListener("close", (event) => resolve(event), { once: true }),
    );
    socket.send(JSON.stringify({ type: "hello", clientId: "plain", protocolVersion: 2 }));
    const event = await closed;
    expect([event.code, event.reason]).toEqual([1008, E2EE_HANDSHAKE_FAILED]);
  });
});

describe("encryptedHostnames", () => {
  test("refuses plain /ws and HTTP for the encrypted Host but allows /ws/e2ee", async () => {
    const plainSocket = new BunWebSocket(`ws://127.0.0.1:${daemon.port}/ws`, {
      headers: { Host: BACKUP_HOST },
    });
    expect(await firstSocketEvent(plainSocket)).not.toBe("open");
    plainSocket.close();

    for (const route of ["/api/health", "/api/status", "/ws", "/api/files/download?token=x"]) {
      const response = await fetch(`http://127.0.0.1:${daemon.port}${route}`, {
        headers: { Host: BACKUP_HOST, Authorization: `Bearer ${PASSWORD}` },
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: "This hostname serves only the encrypted route",
      });
    }

    const info = await withClient(
      encryptedClient(daemon, { key, host: BACKUP_HOST }),
      async (client) => client.getLastServerInfoMessage(),
    );
    expect(info?.e2eePublicKey).toBe(Buffer.from(key).toString("base64url"));
  });

  test("with hostnames: true, no other spelling of the encrypted Host reaches a plain route", async () => {
    expect(daemon.config.hostnames).toBe(true);
    const spellings = [
      "BACKUP.example.test.",
      `${BACKUP_HOST}.:443`,
      `${BACKUP_HOST}, ${BACKUP_HOST}`,
      `${BACKUP_HOST} extra`,
    ];
    for (const host of spellings) {
      const response = await fetch(`http://127.0.0.1:${daemon.port}/api/health`, {
        headers: { Host: host, Authorization: `Bearer ${PASSWORD}` },
      });
      // 403 from the encrypted-Host check, or 400 when the Host does not even make a URL.
      expect([host, [400, 403].includes(response.status)]).toEqual([host, true]);
    }
    const plainSocket = new BunWebSocket(`ws://127.0.0.1:${daemon.port}/ws`, {
      headers: { Host: `${BACKUP_HOST}.` },
    });
    expect(await firstSocketEvent(plainSocket)).not.toBe("open");
    plainSocket.close();
    const info = await withClient(
      encryptedClient(daemon, { key, host: `${BACKUP_HOST}.` }),
      async (client) => client.getLastServerInfoMessage(),
    );
    expect(info?.e2eePublicKey).toBe(Buffer.from(key).toString("base64url"));
  });

  test("other hosts keep their plain routes", async () => {
    const health = await fetch(`http://127.0.0.1:${daemon.port}/api/health`, {
      headers: { Authorization: `Bearer ${PASSWORD}` },
    });
    expect(health.status).toBe(200);
    await withClient(plainClient(daemon), async (client) => {
      expect(client.getConnectionState().status).toBe("connected");
    });
  });

  test("a daemon with encrypted hostnames and no password refuses to start", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "hoorse-e2ee-unprotected-"));
    using _removal = removeAfter(root);
    await expect(
      createTestHoorseDaemon({ encryptedHostnames: [BACKUP_HOST], hoorseHomeRoot: root }),
    ).rejects.toThrow("Refusing daemon.encryptedHostnames with no daemon password");
  });
});
